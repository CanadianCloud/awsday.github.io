import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { hash } from '../platform/auth.mjs';
import { scheduleClash } from '../public/organize/schedule.js';
import { readView } from '../public/organize/api.js';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const origin = 'https://awsday.org';
const slug = 'ottawa';
const event = { title: 'Ottawa', published: true, timezone: 'America/Toronto', startDate: '2028-08-03', applicationOpen: { speaker: true } };
const proposal = { slug, role: 'speaker', name: 'Miriam', title: 'Build a team', track: 'Community', details: 'Practical examples' };

async function fixture() {
  const store = createMemoryStore();
  const mail = [];
  let clock = Date.parse('2028-03-02T10:00:00Z');
  const service = createService({ store, mailer: { async send(m) { mail.push(m); } },
    loginSecret: 'integration-test-key-with-thirty-two-characters',
    now: () => new Date(clock) });
  function client() {
    let cookie;
    return async function request(path, body, expected = 200) {
      const reply = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = reply.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      if (reply.headers.get('content-type')?.includes('text/calendar')) {
        assert.equal(reply.status, expected);
        return reply.text();
      }
      const { data, error } = await reply.json();
      assert.equal(reply.status, expected, path + ' ' + (error || 'succeeded'));
      return data;
    };
  }
  async function login(email) {
    const api = client();
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const owner = await login('owner@example.org');
  const speaker = await login('miriam@attendee.awstest');
  await service.registerApprovedCity({ id: 'ottawa-2028', cityName: event.title, citySlug: slug,
    email: 'owner@example.org', createdAt: new Date().toISOString() });
  await owner('event', { slug, event });
  return { store, owner, speaker, guest: client(), login, service, mail, advance: ms => { clock += ms; } };
}

const workspace = 'workspace?slug=' + slug;

test('a large queue loads in bounded responses with fresh permission and snapshot checks', async () => {
  const { owner, store, guest, login } = await fixture();
  const lead = await login('reviewer@example.org');
  await owner('team', { slug, action: 'add', permissions: ['speaker'], email: 'reviewer@example.org' });
  const pk = 'CITY#' + slug;
  const details = '🚀京都'.repeat(800);
  const entries = Array.from({ length: 550 }, (_, i) => {
    const email = 'test' + i + '@example.org';
    const id = hash(email) + '#' + hash('talk');
    return { pk, sk: 'APPLICATION#' + id, item: {
      role: 'speaker', id, title: 'Talk ' + i, details, email, status: 'submitted', createdAt: '2028-03-02', version: randomUUID(),
    } };
  });
  await store.write(...entries);
  const first = await lead(workspace);
  assert.ok(first.next && first.snapshot);
  const path = workspace + '&snapshot=' + first.snapshot + '&offset=' + first.next;
  await guest(path, undefined, 401);
  const view = await readView(async url => {
    const page = await lead(url);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4_100_000);
    return page;
  }, workspace);
  assert.equal(view.applications.length, entries.length);
  assert.ok(view.applications.every(row => row.details === details));
  await owner('team', { slug, action: 'remove', email: 'reviewer@example.org' });
  await lead(path, undefined, 409);
  const current = await owner(workspace);
  await store.write({ ...entries[0], item: { ...entries[0].item, title: 'Amended' } });
  await owner(workspace + '&snapshot=' + current.snapshot + '&offset=' + current.next, undefined, 409);
});
const decision = (owner, records, status) => owner('desk', {
  slug, action:'bulk', items:records.map(({ id,version }) => ({ id,version })), status, email:true,
  feedback:'Feedback for the applicant',
});
const confirm = { action:'confirmSpeaker', name:'Miriam', bio:'Speaker biography', consent:true };
const manage = (owner, record, data) => owner('desk', { slug, id:record.id, version:record.version, ...data });

test('bulk waitlist decisions, template substitution, private notes, spam release and stale edits', async () => {
  const { owner, speaker, mail, guest } = await fixture();
  const one = await speaker('apply', proposal);
  const two = await speaker('apply', { ...proposal, title:'Second session' });
  const held = await speaker('apply', { ...proposal, title:'Flag for review', details:'https://example.com '.repeat(9) });
  assert.equal(held.spam, undefined);
  const rows = (await owner(workspace)).applications;
  assert.equal(rows.find(r => r.id === held.id).spam, true);
  await owner('desk',{slug,action:'preferences',version:null,alert:'Speaker check-in at 8',templates:{waitlisted:'Thanks {name} for {title} at {event}'}});
  await manage(owner, one, {action:'classify',comment:'Internal review',flag:'No-show',tags:'AWS, cloud,AWS'});
  const results = await decision(owner, [one,two,held], 'waitlisted');
  assert.equal(results.filter(item=>item.error).length, 2);
  assert.equal(results[1].status,'waitlisted');
  assert.match(mail.at(-1).body,/Thanks Miriam for Second session at Ottawa/);
  assert.match(mail.at(-1).body,/Feedback for the applicant/);
  const mine=await speaker(workspace);
  assert.equal(mine.cfp.alert,'Speaker check-in at 8');
  assert.doesNotMatch(JSON.stringify(mine),/Internal review|No-show|Thanks \{name\}/);
  assert.equal(mine.applications.find(r=>r.id===two.id).feedback,'Feedback for the applicant');
  const history=await manage(owner,one,{action:'history'});
  assert.equal(history.length,2);
  await speaker('desk',{slug,action:'history',id:one.id},403);
  await guest('desk',{slug,action:'mailLog'},401);
  const log=await owner('desk',{slug,action:'mailLog'});
  assert.equal(log.at(-1).status,'sent');
  assert.doesNotMatch(JSON.stringify(log),/Feedback for/);
  await manage(owner,held,{action:'classify',spam:false});
  const approved = await decision(owner,(await owner(workspace)).applications,'approved');
  assert.ok(approved.every(item=>item.status==='approved'));
});

test('live room links, public edits, calendar attachments and change tracking share one program', async () => {
  const { owner, speaker, service, mail, advance } = await fixture();
  await owner('event',{slug,event:{...event,rooms:[{name:'Stage',streamUrl:'https://example.com/stream'}]}});
  await owner('desk',{slug,action:'preferences',calendar:true,version:null});
  const { id }=await speaker('apply',proposal);
  const accepted=await owner('review',{slug,id,status:'approved'});
  const profile=await speaker('participant',{slug,id,version:accepted.version,...confirm});
  const scheduled=await owner('participant',{slug,id,version:profile.version,action:'scheduleSpeaker',date:event.startDate,start:'10:00',end:'10:45',room:'Stage',color:'#ff8000',recordingUrl:'https://example.org/replay'});
  assert.equal(scheduled.emailSent,undefined);
  assert.equal((await service.digest.flush()).sent,0);
  advance(24 * 60 * 60_000);
  assert.equal((await service.digest.flush()).sent,0, 'Changed time slots alone do not send a summary');
  await owner('message', { slug, id, message: 'Please confirm the timing in private.' });
  assert.equal((await service.digest.flush()).sent,0);
  advance(24 * 60 * 60_000);
  assert.equal((await service.digest.flush()).sent,1);
  assert.match(mail.at(-1).body, /Speaker · 1 new message/);
  assert.doesNotMatch(mail.at(-1).body, /confirm the timing/);
  assert.match(mail.at(-1).calendar,/DTSTART:20280803T140000Z/);
  await manage(owner,scheduled,{action:'content',...proposal,title:'Better title',name:'Miriam',bio:'Updated biography'});
  const route=createHttpHandler({service});
  const get=path=>route(new Request('https://ottawa.awsday.org/'+path));
  const program=await (await get('attend/agenda.json')).json();
  assert.equal(program.sessions[0].title,'Better title');
  assert.equal(program.sessions[0].color,'#ff8000');
  assert.equal(program.sessions[0].streamUrl,'https://example.com/stream');
  assert.equal(program.sessions[0].recordingUrl,'https://example.org/replay');
  assert.doesNotMatch(JSON.stringify(program),/miriam@attendee|Internal review/);
  const page=await (await get('')).text();
  assert.match(page,/Open attendee schedule/);
  assert.match(page,/Updated biography/);
  assert.match(page,/Watch recording/);
  const view=await owner(workspace);
  await owner('event',{slug,revision:view.revision,event:{...view.event,sections:{schedule:{enabled:false}}}});
  assert.deepEqual((await (await get('attend/agenda.json')).json()).sessions,[]);
  assert.doesNotMatch(await (await get('')).text(),/Better title|Watch recording|Open attendee schedule/);
});

test('large mailings resume after each reserved batch without duplicate recipients or exposing addresses', async () => {
  const { owner, store, mail, login }=await fixture();
  const communications = await login('press@example.org');
  await owner('team',{slug,email:'press@example.org',action:'add',permissions:['communications']});
  const pk='CITY#'+slug;
  const addresses=Array.from({length:80},(_,index)=>'guest'+index+'@example.org');
  const entries=addresses.map((email,index)=>({
    pk,sk:'APPLICATION#'+hash(email)+'#'+hash('talk-'+index),
    item:{role:'speaker',id:String(index),email,status:'approved',createdAt:new Date().toISOString(),version:randomUUID()},
  }));
  entries[0].item.coSpeakers=[{email:'co@example.org',acceptedAt:new Date().toISOString()},{email:'pending@example.org'}];
  await store.write(...entries);
  const start=mail.length;
  const command={slug,role:'speaker',subject:'Arrival',body:'Here are directions',email:true};
  let delivery = await communications('announcement',command);
  assert.equal(delivery.delivery.pending,66);
  const resume={slug,role:'speaker',action:'resume',id:delivery.id};
  await communications('announcement',command);
  for(let i=0;i<6 && delivery.delivery.pending;i++) delivery=await communications('announcement',resume);
  assert.deepEqual(delivery.delivery,{sent:81,failed:0,pending:0});
  await communications('announcement',resume);
  assert.equal(mail.length-start,81);
  assert.deepEqual(new Set(mail.slice(start).map(e=>e.to)),new Set([...addresses,'co@example.org']));
  assert.doesNotMatch(JSON.stringify(await communications(workspace)),/guest[0-9]|co@example|lastBatch/);
  assert.equal((await owner('desk',{slug,action:'mailLog'})).length,81);
});

test('annual copy preserves the setup in a closed draft without exposing invitation links or old submissions',async()=>{
  const {owner,speaker,guest}=await fixture();
  await owner('cfp',{slug,action:'settings',version:null,settings:{fields:[{id:'tools',type:'text',scope:'session',label:'Tools'}]}});
  const prefs=await owner(workspace);
  await owner('cfp',{slug,action:'issueLateLink',version:prefs.cfp.version});
  await speaker('apply',proposal);
  await owner('edition',{slug,revision:prefs.revision,year:'2028',nextYear:'2029',copySetup:true});
  const next=await owner(workspace);
  assert.equal(next.event.published,false);
  assert.equal(next.event.applicationOpen.speaker,false);
  assert.equal(next.event.timezone,event.timezone);
  assert.equal(next.cfp.fields[0].label,'Tools');
  assert.equal(next.cfp.hasLateLink,false);
  assert.deepEqual(next.applications,[]);
  await guest('city?slug='+slug,undefined,404);
});

test('restricted developer and reader permissions remain separate from voting, records and write access',async()=>{
  const {owner,speaker,login}=await fixture();
  const email='visitor@example.org', visitor=await login(email);
  await speaker('apply',proposal);
  await owner('team',{slug,email,action:'add',permissions:['developer','website']},400);
  await owner('team',{slug,email,action:'add',permissions:['developer']});
  const dev=await visitor(workspace);
  assert.equal(dev.operations,undefined);
  assert.deepEqual(dev.applications,[]);
  assert.deepEqual(dev.team,[]);
  await visitor('desk',{slug,action:'mailLog'},403);
  await visitor('event',{slug,event},403);
  await owner('team',{slug,email,action:'permissions',permissions:['reader']});
  const reader=await visitor(workspace);
  assert.deepEqual(reader.operations,[]);
  assert.deepEqual(reader.applications,[]);
  await visitor('operations',{slug,action:'status'},403);
});

test('drag-and-drop preview catches co-presenters and manual room reservations',()=>{
  const slot={date:event.startDate,start:'11:00',end:'11:45',room:'Green'};
  const current={id:'A',email:'one@example.org',name:'One'};
  const other={id:'B',email:'two@example.org',coSpeakers:[{email:current.email,acceptedAt:'yesterday'}],slot:{...slot,room:'Blue'}};
  assert.match(scheduleClash([other],event,current,slot),/Speaker conflict/);
  assert.match(scheduleClash([],{...event,schedule:[{...slot,track:'Green'}]},current,slot),/Conflict/);
  assert.equal(scheduleClash([other],event,current,{...slot,start:'11:45',end:'12:30'}),'');
});
