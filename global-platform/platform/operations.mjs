import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug, emailAddress, localClock, text } from './event.mjs';
import { checkEdition, checkVersion, cityKey, eventKey, must, ownerOf, permissionsOf, restrictedRoles } from './editions.mjs';

const prefix = 'OPERATION#';
const statuses = {
  task: ['open', 'active', 'blocked', 'done'],
  meeting: ['scheduled', 'done', 'cancelled'],
  run: ['scheduled', 'active', 'done', 'cancelled'],
};

function validateStatus(kind, status) {
  must(statuses[kind].includes(status), 400, 'Choose a valid status for this item.');
  return status;
}

function meetingLink(value) {
  const raw = text(value, 'meeting link', 700);
  if (!raw) return '';
  const url = URL.canParse(raw) && new URL(raw);
  must(url && url.protocol === 'https:' && !url.username && !url.password, 400, 'Enter an HTTPS meeting link.');
  return url.href;
}

// Keep the committee's chosen local times and the actual instants together. A
// subsequent change to the website time zone should not move existing meetings.
function schedule(kind, body, timezone) {
  const names = kind === 'task' ? ['due'] : ['start', 'end'];
  const values = {};
  const instant = localClock(timezone);
  for (const name of names) {
    const input = text(body[name], name + ' date and time', 16, kind !== 'task');
    if (!input) continue;
    must(timezone, 409, 'Save a time zone under Event website before scheduling.');
    values.timezone = timezone;
    values[name] = input;
    values[name + 'At'] = new Date(instant(input, name + ' time')).toISOString();
  }
  if (kind !== 'task') {
    must(values.startAt < values.endAt, 400, 'Choose an end time after the start.');
  }
  return values;
}

function view({ pk, sk, ...item }) {
  return item;
}

export function createOperations({ store, getOrganizer, now }) {
  async function list(pk) {
    return (await store.list(pk, prefix)).map(view);
  }

  async function update(user, body) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    checkEdition(city, body);
    const pk = eventKey(city);
    const { action } = body;
    const manage = permissionsOf(member).includes('operations');
    must(!permissionsOf(member).some(key => restrictedRoles.includes(key)), 403, 'Committee editing access is required.');
    must(['create', 'update', 'delete', 'status'].includes(action), 400, 'Choose a valid committee action.');
    must(manage || action === 'status', 403, 'Only committee operations managers can change the plan.');
    const create = action === 'create';
    const id = create ? randomUUID() : body.id;
    must(typeof id === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),
      400, 'Choose an existing committee item.');
    const sk = prefix + id;
    const current = create ? null : await store.get(pk, sk);
    if (!create) {
      must(current, 404, 'That committee item no longer exists.');
      must(manage || (current.kind === 'task' && current.assignee === user.email),
        403, 'You can only update the status of tasks assigned to you.');
      must(body.version === current.version, 409, 'This item changed. Refresh before saving.');
    }
    const write = { pk, sk, version: current?.version ?? null };
    if (action === 'delete') {
      await store.write(write, ...guards);
      return { deleted: true, id };
    }
    const stamp = now().toISOString();
    let item;
    if (action === 'status') {
      // Assigned committee members can adjust progress without the ability
      // to rewrite titles, private notes, deadlines or the person responsible.
      item = { ...view(current), status: validateStatus(current.kind, body.status) };
    } else {
      const kind = current?.kind ?? body.kind;
      must(typeof kind === 'string' && Object.hasOwn(statuses, kind), 400, 'Choose a task, meeting or run of show item.');
      const assignee = emailAddress(body.assignee);
      // Ownership and the actor's membership are already checked in guards.
      // Guard other assignees too, without checking a DynamoDB key twice.
      if (assignee !== ownerOf(city) && !(member.role === 'organizer' && assignee === user.email)) {
        const assigned = await store.get(cityKey(city.slug), 'TEAM#' + hash(assignee));
        must(assigned?.role === 'organizer', 400, 'Choose someone from the current committee.');
        guards.push(checkVersion(assigned));
      }

      let timezone;
      if (kind !== 'task' || body.due) {
        if (current?.timezone && (body.timezone === undefined || body.timezone === current.timezone)) {
          timezone = current.timezone;
        } else {
          const saved = await store.get(pk, 'EVENT');
          timezone = saved?.event.timezone;
          if (saved) guards.push(checkVersion(saved));
          if (body.timezone !== undefined) {
            must(body.timezone === timezone, 409, 'The event time zone changed. Refresh before scheduling.');
          }
        }
      }
      item = {
        id, kind, assignee, createdAt: current?.createdAt ?? stamp,
        title: text(body.title, 'title', 160, true),
        notes: text(body.notes, 'notes', 3000),
        status: validateStatus(kind, body.status ?? current?.status ?? statuses[kind][0]),
        ...schedule(kind, body, timezone),
      };
      if (kind !== 'task') item.location = text(body.location, 'location', 200);
      if (kind === 'meeting') {
        item.link = meetingLink(body.link);
        item.agenda = text(body.agenda, 'agenda', 1600);
      }
    }
    item.updatedAt = stamp;
    item.updatedBy = user.email;
    item.version = randomUUID();
    await store.write({ ...write, item }, ...guards);
    return item;
  }

  return { list, update };
}
