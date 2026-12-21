import { button, field, form, node, paragraph, panel, value } from './dom.js'

const row = (...children) => node('div', { className:'row' }, children)
const pair = (...children) => node('div', { className:'fields two' }, children)
const group = (...children) => node('div', { className:'stack compact' }, children)
const help = label => paragraph(label, 'helper')
const key = name => (name || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
const duration = (start, end) => minute(end) - minute(start)
const minute = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(-2))
const clock = n => n < 0 || n >= 1440 ? '' : String(Math.floor(n / 60)).padStart(2,'0') + ':' + String(n % 60).padStart(2,'0')
const people = r => [r.email, ...(r.coSpeakers || []).filter(p => p.acceptedAt).map(p => p.email)]

export function scheduleClash(records, event, record, slot) {
  const authors = people(record)
  const names = [record.name, record.profile?.name, ...(record.coSpeakers || []).map(p=>p.name)].filter(Boolean).map(key)
  const overlaps = other => other && (other.date || event.startDate) === slot.date &&
    other.start < slot.end && (other.end ? other.end > slot.start : other.start >= slot.start)
  for (const other of records) {
    if (record.id === other.id || !overlaps(other.slot)) continue
    if (people(other).some(email => authors.includes(email))) return 'Speaker conflict with “' + other.title + '”.'
    if (key(other.slot.room) === key(slot.room)) return 'Room conflict with “' + other.title + '”.'
  }
  for (const other of event.schedule || []) if (overlaps(other)) {
    if (key(other.room || other.track) === key(slot.room) || names.includes(key(other.speaker))) return 'Conflict with “' + other.title + '”.'
  }
  return ''
}

function roomEditor({ workspace, api, action, refresh, notify }) {
  const event = workspace.event
  const rooms = group()
  let index = 0
  function add(item = {}) {
    const id = ++index
    const editor = node('div', { className:'edit-row stack compact' },
      field('Room name', 'room' + id, { required:true, maxLength:80, value:item.name }),
      pair(field('Room stream', 'stream' + id, { type:'url', value:item.streamUrl, maxLength:700 }),
        field('Room recordings', 'record' + id, { type:'url', value:item.recordingUrl, maxLength:700 })),
      row(button('Remove room', { className:'button small quiet', onclick:()=>editor.remove() })))
    editor.dataset.id = id
    rooms.append(editor)
  }
  event.rooms?.forEach(add)
  return node('details', { className:'editor-options' }, node('summary', {}, 'Rooms, streams and recordings'),
    form(data => action(() => {
      const entries = [...rooms.children].map(element => {
        const id = element.dataset.id
        return { name:value(data,'room'+id), streamUrl:value(data,'stream'+id), recordingUrl:value(data,'record'+id) }
      })
      return api('event', { slug:workspace.city.slug, edition:workspace.edition, revision:workspace.revision, event:{ ...event, rooms:entries } })
    }, async () => { await refresh(); notify('Rooms saved.') }),
    help('Room links apply to sessions without their own links. Removing a room leaves existing time slots in place.'),
    rooms, row(button('Add room', { onclick:()=>add(), className:'button secondary' }), button('Save rooms', { type:'submit' }))))
}

export function schedulePanel(options) {
  const { workspace, saveFor, email, notify } = options
  const event = workspace.event
  if (!event?.startDate || !event?.timezone) return panel('Schedule builder', help('Set a date and time zone under Event website to begin.'))
  const records = workspace.applications.filter(r=>r.role==='speaker' && r.status==='approved' && !r.withdrawnAt && !r.spam)
  const editable = records.filter(r=>r.email !== email)
  const rooms = [...new Set([...(event.rooms || []).map(r=>r.name), ...records.map(r=>r.slot?.room),
    ...(event.schedule || []).map(r=>r.room || r.track)].filter(Boolean))]
  const schedule = group()
  const status = node('p', { className:'helper', role:'status' })
  const manual = event.schedule || []
  const date = field('Day', 'boardDay', { type:'date', value:event.startDate, min:event.startDate, max:event.endDate || event.startDate, required:true })
  const day = () => date.querySelector('input').value
  const selection = field('Accepted session', 'talk', { type:'select', items:editable.map(r=>[r.id,r.title+' · '+r.name]), value:editable[0]?.id })
  const chosen = () => editable.find(r=>r.id === selection.querySelector('select').value)
  const room = field('Room', 'room', { required:true, maxLength:80, list:'board-rooms', value:rooms[0] || 'Main hall' })
  const start = field('Start', 'start', { type:'time', required:true, value:'09:00' })
  const end = field('End', 'end', { type:'time', required:true, value:'09:45' })
  const color = field('Session color', 'color', { type:'color', value:'#104633' })
  const stream = field('Session stream', 'streamUrl', { type:'url', maxLength:700 })
  const recording = field('Session recording', 'recordingUrl', { type:'url', maxLength:700 })
  const inputs = { room, start, end, color, streamUrl:stream, recordingUrl:recording }
  const values = () => ({ date:day(), ...Object.fromEntries(Object.entries(inputs).map(([k, field])=>[k,field.querySelector('input').value])) })
  function preview() {
    const slot = values()
    const target = chosen()
    const error = !target ? '' : !slot.date || !slot.room.trim() || !slot.start || slot.start >= slot.end
      ? 'Choose a room and an end time after the start.' : scheduleClash(records, event, target, slot)
    status.textContent = error || (target ? 'No conflicts in the visible schedule. Saving checks all reserved times.' : '')
    status.className = error ? 'error' : 'helper'
    return !!target && !error
  }
  function choose(record, move = false) {
    if (!record || record.email === email) return
    selection.querySelector('select').value = record.id
    if (record.slot) {
      for (const [k, field] of Object.entries(inputs)) field.querySelector('input').value = record.slot[k] || (k === 'color' ? '#104633' : '')
      if (!move) date.querySelector('input').value = record.slot.date
    } else {
      stream.querySelector('input').value = ''
      recording.querySelector('input').value = ''
      color.querySelector('input').value = '#104633'
    }
    preview()
  }
  selection.addEventListener('change', () => { choose(chosen()); draw() })
  const editor = form(() => {
    if (preview()) return saveFor(chosen(), { action:'scheduleSpeaker', ...values() }, 'Time slot saved.')
  }, selection, pair(room,color), pair(start,end), pair(stream, recording), status,
  row(button('Save placement', { type:'submit' }), button('Release slot', { className:'button quiet', onclick:()=>{
    const record = chosen()
    if (!record?.slot) return notify('Choose a scheduled talk first.', true)
    if (confirm('Release this time slot and remove the talk from the agenda?')) saveFor(record,{ action:'clearSpeakerSlot' },'Time slot released.')
  } })))
  editor.addEventListener('input', preview)
  function card(record) {
    const editable = record.email !== email
    const card = button([record.slot && record.slot.start+'–'+record.slot.end, record.title, record.confirmedAt ? 'Confirmed' : 'Invited'].filter(Boolean).join(' · '), {
      className:'board-card', disabled:!editable, draggable:editable, onclick:()=>{ choose(record); draw(); editor.scrollIntoView({block:'center'}) },
      ondragstart:e=>{ e.dataTransfer.setData('text/plain', record.id); e.dataTransfer.effectAllowed='move' },
    })
    if (/^#[a-f0-9]{6}$/i.test(record.slot?.color)) card.style.borderLeftColor = record.slot.color
    return card
  }
  function draw() {
    const labels = [...new Set([...rooms, values().room.trim()].filter(Boolean))]
    const onDay = records.filter(r=>r.slot?.date === day())
    const blocks = manual.filter(s=>(s.date || event.startDate)===day())
    const board = node('div', { className:'room-board' })
    for (const name of labels) {
      const items = onDay.filter(r=>key(r.slot.room)===key(name)).map(r=>[r.slot.start,card(r)])
      for (const s of blocks.filter(s=>key(s.room || s.track)===key(name))) items.push([s.start,help(s.start+' · '+s.title)])
      const lane = node('section', { className:'room-lane stack compact',
        ondragover:e=>e.preventDefault(), ondrop:e=>{
          e.preventDefault()
          const target = editable.find(r=>r.id===e.dataTransfer.getData('text/plain'))
          if (!target) return
          choose(target, true)
          room.querySelector('input').value=name
          const from = e.target.closest('[data-time]')?.dataset.time
          if (from) {
            const length = duration(values().start,values().end) || 45
            start.querySelector('input').value=from
            end.querySelector('input').value=clock(minute(from)+length)
          }
          preview()
          editor.scrollIntoView({block:'center'})
        },
      },node('strong', {}, name),items.sort(([a],[b])=>a.localeCompare(b)).map(item=>item[1]),
      node('div', { className:'board-times' }, Array.from({length:12},(_,i)=>{
        const time=clock((8+i)*60)
        return button(time, { 'data-time':time, className:'board-time', onclick:()=>{
          const length = duration(values().start,values().end) || 45
          room.querySelector('input').value=name
          start.querySelector('input').value=time
          end.querySelector('input').value=clock(minute(time)+length)
          preview()
        } })
      })))
      board.append(lane)
    }
    schedule.replaceChildren(board, ...blocks.filter(s=>!(s.room || s.track)).map(s=>help(s.start+' · '+s.title)))
  }
  choose(chosen())
  date.addEventListener('change', ()=>{ draw(); preview() })
  room.addEventListener('change',draw)
  draw()
  return panel('Schedule builder', help('Times follow ' + event.timezone + '. Add breaks, registration and other service sessions in Event website.'),
    workspace.permissions.includes('website') ? roomEditor(options) : null,
    node('datalist',{id:'board-rooms'},rooms.map(value=>node('option',{value}))),
    help('Drag a session onto a room or hour, or select a session and time. Review the placement and save.'),
    date, editable.length ? editor : help('Approve proposals to start scheduling. Another organizer must schedule your own proposal.'),
    node('h3', {},'Unscheduled'), row(records.filter(r=>!r.slot).map(card)), schedule)
}
