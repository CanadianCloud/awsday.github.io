import { randomUUID } from 'node:crypto';
import { text } from './event.mjs';
import { must } from './editions.mjs';

export const defaults = {
  fields: [], maxSubmissions: 0, maxCoSpeakers: 3, color: '#104633',
  edits: 'open', instructions: '', share: false, notify: false, receipt: false,
};

function line(raw, label, max, required = false) {
  const value = text(raw, label, max, required);
  must(!/[\r\n\u0000-\u001f]/.test(value), 400, 'Use one line for ' + label + '.');
  return value;
}

function number(n, max, label) {
  must(Number.isInteger(n) && n >= 0 && n <= max, 400, 'Choose a ' + label + ' limit from 0 to ' + max + '.');
  return n;
}

function question(input, seen) {
  must(input && typeof input === 'object', 400, 'Enter a question.');
  const { id, type, scope } = input;
  must(typeof id === 'string' && /^[a-zA-Z0-9][\w-]{0,49}$/.test(id) && !(id in {}) && !seen.has(id), 400, 'Each question needs a unique identifier.');
  const label = line(input.label, 'question label', 100, true);
  must(['session', 'speaker', 'followup'].includes(scope), 400, 'Choose a question group.');
  must(['text', 'long', 'link', 'consent', 'select', 'multi', 'file'].includes(type), 400, 'Choose a question type.');
  const options = [];
  if (['select', 'multi'].includes(type)) {
    must(Array.isArray(input.options) && input.options.length >= 1 && input.options.length <= 40,
      400, 'Enter 1 to 40 choices for ' + label + '.');
    for (const option of input.options) options.push(line(option, 'choice', 100, true));
    must(options.length === new Set(options).size, 400, 'Remove duplicate choices from ' + label + '.');
  }
  const when = line(input.when, 'condition', 50);
  const equals = when ? line(input.equals, 'condition value', 100, true) : '';
  if (when) {
    const parent = seen.get(when);
    must(parent && (parent.scope === 'followup') === (scope === 'followup') &&
      (parent.type === 'consent' ? equals === 'Yes' : parent.options.includes(equals)), 400,
    'The condition for ' + label + ' needs an earlier choice from the same stage.');
    must(!input.locked || parent.locked, 400, 'A locked question must depend on a locked choice.');
  }
  const shareable = scope !== 'followup' && !['file', 'consent', 'long'].includes(type);
  const field = {
    id, label, scope, type, options, when, equals, required: input.required === true, locked: input.locked === true,
    public: shareable && input.public === true,
    review: scope === 'session' && !['file', 'consent'].includes(type) && input.review === true,
  };
  seen.set(id, field);
  return field;
}

export function formSettings(input) {
  must(input && typeof input === 'object' && !Array.isArray(input), 400, 'Enter submission form settings.');
  const values = { ...defaults, ...input };
  must(Array.isArray(values.fields) && values.fields.length <= 30, 400, 'Use up to 30 extra questions.');
  const seen = new Map();
  const fields = values.fields.map(field => question(field, seen));
  must(Buffer.byteLength(JSON.stringify(fields)) <= 100_000, 413, 'Shorten the questions and answer choices.');
  must(fields.filter(field => field.public).length <= 10, 400, 'Choose up to 10 public fields.');
  must(typeof values.color === 'string' && /^#[0-9a-f]{6}$/i.test(values.color), 400, 'Choose a brand color.');
  must(['open', 'always', 'locked'].includes(values.edits), 400, 'Select an editing policy.');
  return {
    fields, edits: values.edits, color: values.color, share: values.share === true, notify: values.notify === true,
    receipt: values.receipt === true, instructions: text(values.instructions, 'speaker instructions', 2500),
    maxSubmissions: number(values.maxSubmissions, 100, 'session'),
    maxCoSpeakers: number(values.maxCoSpeakers, 10, 'co-speaker'),
  };
}

function matches(field, answers) {
  if (!field.when) return true;
  const choice = answers[field.when];
  return Array.isArray(choice) ? choice.includes(field.equals) : choice === true ? field.equals === 'Yes' : choice === field.equals;
}

function plainAnswer(field, raw) {
  if (field.type === 'consent') return raw === true;
  if (field.type === 'multi') {
    const values = raw ?? [];
    must(Array.isArray(values) && values.every(item => field.options.includes(item)), 400, 'Use the listed choices for ' + field.label + '.');
    return [...new Set(values)];
  }
  const value = text(raw, 'response', field.type === 'long' ? 2500 : 500);
  if (value && field.type === 'select') must(field.options.includes(value), 400, 'Select a listed choice for ' + field.label + '.');
  if (value && field.type === 'link') {
    const url = URL.parse(value);
    must(url?.protocol === 'https:' && !url.username && !url.password, 400, 'Provide a valid HTTPS link for ' + field.label + '.');
  }
  return value;
}

export function publicAnswers(row) {
  return (row.sharedAnswers || []).map(({ label, value }) => ({ label, value }));
}

export async function responses({ store, pk, user, settings, body, previous, followup = false, draft = false }) {
  must(body.answers == null || (typeof body.answers === 'object' && !Array.isArray(body.answers)), 400, 'Submit the answers as a group.');
  const fields = settings.fields.filter(field => (field.scope === 'followup') === followup);
  const answers = {};
  const labels = {};
  const sharedAnswers = [];
  const writes = [];
  let fileBytes = 0;
  for (const field of fields) {
    const { id, type, locked, label } = field;
    if (!matches(field, answers)) continue;
    const old = previous?.answers?.[id];
    const keep = locked && old != null;
    const raw = keep ? old : body.answers?.[id];
    let value;
    if (type === 'file' && raw) {
      const fileId = raw.id;
      must(validFile(fileId), 400, 'Upload a file for ' + label + '.');
      if (old?.id === fileId) value = old;
      else {
        const file = await store.get(pk, 'CFP_FILE#' + fileId);
        must(file && file.owner === user.email && file.question === id && file.received === file.size &&
          file.expiresAt > Date.now() / 1000,
          409, 'Upload the file again for ' + label + '.');
        value = { id: fileId, name: file.name, size: file.size };
        if (!draft) {
          fileBytes += file.size;
          must(fileBytes <= 3_000_000, 413, 'Keep new files under 3 MB per save.');
          const parts = await store.list(fileKey(pk, fileId));
          must(parts.length === file.count && parts.reduce((n, part) => n + part.data.length, 0) === file.size,
            409, 'The file expired. Upload it again.');
          // Promote draft chunks in the same transaction as their application.
          for (const { pk, sk, expiresAt, ...item } of [...parts, file]) {
            writes.push({ pk, sk, version: item.version, item: { ...item, version: randomUUID() } });
          }
        }
      }
    } else if (type !== 'file') value = plainAnswer(field, raw);
    if (!value || (Array.isArray(value) && !value.length)) {
      must(!field.required || draft, 400, 'Complete the required question “' + label + '”.');
      continue;
    }
    labels[id] = label;
    answers[id] = value;
    if (field.public && body.shareAnswers === true) {
      const display = Array.isArray(value) ? value.join(', ') : value;
      must(display.length <= 500, 400, 'Keep public responses under 500 characters.');
      sharedAnswers.push({ label, value: display });
    }
  }
  return { answers, labels, sharedAnswers, writes };
}

const validFile = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const fileKey = (pk, id) => pk + '#CFP_FILE#' + id;
const chunkSize = 240_000;
const expiry = () => Math.floor(Date.now() / 1000) + 30 * 86400;

// The browser sends sequential chunks. Neither files nor their base64 content
// enter the dashboard payload. Abandoned uploads expire with the draft.
export async function upload({ store, pk, city, user, auth, body, settings, guards }) {
  const { fileId, question, size } = body;
  const field = settings.fields.find(item => item.id === question && item.type === 'file');
  must(field, 400, 'Choose a current file question.');
  const id = fileId || randomUUID();
  must(validFile(id), 400, 'Choose a valid upload.');
  const sk = 'CFP_FILE#' + id;
  let prior;
  if (fileId) {
    prior = await store.get(pk, sk);
    must(prior?.owner === user.email && prior.question === question && prior.expiresAt,
      403, 'This upload is unavailable.');
  } else {
    must(Number.isInteger(size) && size > 0 && size <= 3_000_000, 413, 'Choose a non-empty file up to 3 MB.');
    const name = line(body.name, 'file name', 140, true).replace(/[^a-zA-Z0-9._() -]/g, '_');
    must(/\.(pdf|pptx|docx|txt|png|jpe?g)$/i.test(name), 400, 'Choose a PDF, PPTX, DOCX, TXT, PNG or JPEG.');
    await auth.takeLimit('cfp-upload', city.slug + '/' + user.email, 20, 86400);
    prior = { owner: user.email, question, size, name, received: 0, count: 0, expiresAt: expiry() };
  }
  must(prior.received < prior.size && prior.count === body.index, 409, 'The upload is out of sequence.');
  const data = typeof body.data === 'string' && Buffer.from(body.data, 'base64');
  must(data && data.length === Math.min(prior.size - prior.received, chunkSize) &&
    data.toString('base64') === body.data, 400, 'Upload a valid file chunk.');
  const received = prior.received + data.length;
  const item = { ...prior, received, count: prior.count + 1, version: randomUUID() };
  await store.write(...guards,
    { pk, sk, version: prior.version ?? null, item },
    { pk: fileKey(pk, id), sk: String(prior.count).padStart(2, '0'), version: null,
      item: { data, expiresAt: prior.expiresAt, version: randomUUID() } });
  return { id, name: item.name, size: item.size };
}

export async function download(store, pk, fileId) {
  must(validFile(fileId), 400, 'Choose a file.');
  const parts = await store.list(fileKey(pk, fileId));
  must(parts.length, 404, 'This file is unavailable.');
  return { data: Buffer.concat(parts.map(item => Buffer.from(item.data))).toString('base64') };
}
