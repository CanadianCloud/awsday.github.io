import { randomUUID } from 'node:crypto';
import { citySlug, validateEvent } from './event.mjs';
import { checkEdition, checkVersion, eventKey, must, ownerOf } from './editions.mjs';
import { formSettings } from './cfp-fields.mjs';

const itemId = () => 'item-' + randomUUID();
const titleFor = city => 'AWS Community Day ' + city.name;
const cleanLabel = raw => {
  const label = String(raw || '').trim();
  return /@|https?:|www\.|mailto:|tel:|[\r\n]/i.test(label) || label.replace(/\D/g, '').length >= 7 ? '' : label;
};

export function templateForm(settings) {
  const { fields, color, edits, maxSubmissions, maxCoSpeakers } = formSettings(settings || {});
  const allowed = new Set();
  const questions = [];
  for (const question of fields) {
    if (!cleanLabel(question.label) || question.options.some(option => !cleanLabel(option)) ||
      (question.when && !allowed.has(question.when))) continue;
    allowed.add(question.id);
    questions.push({ ...question, public: false, review: false });
  }
  return formSettings({ fields: questions, color, edits, maxSubmissions, maxCoSpeakers });
}

// Copy only the editable program layout. Participant-generated listings and
// stream links are intentionally absent. Dates and signups start unset.
export function templateEvent(city, event) {
  const sections = Object.fromEntries(Object.entries(event.sections || {}).map(([key, rule]) =>
    [key, { enabled: rule.enabled !== false }]));
  const rooms = (event.rooms || []).map(room => ({ name: cleanLabel(room.name) })).filter(room => room.name);
  const schedule = (event.schedule || []).map((session, index) => {
    const { start, end, color } = session;
    const service = /^(registration|welcome|opening remarks|breakfast|lunch|dinner|coffee break|break|closing remarks|networking|check-in)$/i;
    const title = service.test(session.title) ? session.title : 'Session ' + (index + 1);
    return { id: itemId(), title, start, end, color, track: cleanLabel(session.room || session.track), room: cleanLabel(session.room) };
  });
  return validateEvent({ title: titleFor(city), timezone: event.timezone, sections, rooms, schedule });
}

function sample(city, now) {
  const startDate = city.edition ? city.edition + '-06-01' : new Date(now.getTime() + 60 * 86400000).toISOString().slice(0, 10);
  const schedule = [
    ['09:00', '09:30', 'Registration', 'Lobby', '#52675e'],
    ['09:30', '10:00', 'Opening remarks', 'Main hall', '#104633'],
    ['10:00', '10:40', 'Example session · Exploring cloud storage', 'Main hall', '#164d7d'],
    ['10:00', '10:40', 'Example session · Designing serverless apps', 'Workshop room', '#87384d'],
    ['10:40', '11:00', 'Coffee break', 'Lobby', '#52675e'],
  ].map(([start, end, title, room, color]) => ({ id: itemId(), date: startDate, start, end, title, room, track: room, color }));
  return {
    event: validateEvent({
      title: titleFor(city), summary: 'Example draft. Replace these dates, rooms and sessions before publication.',
      startDate, timezone: 'UTC', schedule, rooms: ['Main hall', 'Workshop room', 'Lobby'].map(name => ({ name })),
    }),
    settings: formSettings({ fields: [
      { id: 'format', type: 'select', label: 'Session format', scope: 'session', required: true, options: ['Talk', 'Workshop'] },
      { id: 'equipment', type: 'long', label: 'Workshop equipment needed', scope: 'session', when: 'format', equals: 'Workshop' },
      { id: 'experience', type: 'select', label: 'Audience experience', scope: 'session', options: ['New to AWS', 'Intermediate', 'Advanced'] },
    ] }),
  };
}

export function createDemo({ store, getCity, getOrganizer, now = () => new Date() }) {
  async function update(user, body) {
    const slug = citySlug(body.slug);
    const { city, guards } = await getOrganizer(slug, user);
    must(ownerOf(city) === user.email, 403, 'Only the city owner can start a draft from a template.');
    checkEdition(city, body);
    must(!body.year, 409, 'A past edition is read only.');
    const pk = eventKey(city);
    const [existing, targetSettings] = await Promise.all([store.get(pk, 'EVENT'), store.get(pk, 'CFP_SETTINGS')]);
    must(!existing, 409, 'An event already exists. Refresh to see the current draft.');
    let event, settings;
    if (body.action === 'sample') {
      ({ event, settings } = sample(city, now()));
    } else {
      must(body.action === 'copy', 400, 'Choose to copy a setup or create an example.');
      const sourceSlug = citySlug(body.source);
      must(sourceSlug !== slug, 400, 'Choose a different city you own.');
      const source = await getCity(sourceSlug);
      must(ownerOf(source) === user.email, 403, 'You must own both city sites.');
      const sourcePk = eventKey(source);
      const [saved, form] = await Promise.all([store.get(sourcePk, 'EVENT'), store.get(sourcePk, 'CFP_SETTINGS')]);
      must(saved, 409, 'The selected city does not have a saved event yet.');
      guards.push(checkVersion(source), checkVersion(saved),
        { pk: sourcePk, sk: 'CFP_SETTINGS', version: form?.version ?? null, check: true });
      event = templateEvent(city, saved.event);
      settings = templateForm(form);
    }
    must(Buffer.byteLength(JSON.stringify(event)) < 115_000, 413, 'The source schedule is too large for an editable copy.');
    // Initial drafts leave the existing public placeholder or legacy site alone.
    // A concurrent setup, ownership change or rollover aborts the entire write.
    await store.write(...guards,
      { pk, sk: 'EVENT', version: null, item: { event, version: randomUUID(), year: '' } },
      targetSettings ? checkVersion(targetSettings) :
        { pk, sk: 'CFP_SETTINGS', version: null, item: { ...settings, version: randomUUID() } });
    return { saved: true, keptForm: !!targetSettings };
  }
  return { update };
}
