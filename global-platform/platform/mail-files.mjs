import { randomUUID } from 'node:crypto';
import { must, editionOf } from './editions.mjs';
import { Problem } from './event.mjs';

const totalLimit = 2 * 1024 * 1024;
const formats = {
  pdf: ['application/pdf', '255044462d'],
  png: ['image/png', '89504e470d0a1a0a'],
  jpg: ['image/jpeg', 'ffd8ff'],
  jpeg: ['image/jpeg', 'ffd8ff'],
  txt: ['text/plain'],
  csv: ['text/csv'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '504b0304'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '504b0304'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '504b0304'],
};

function validatedFile(filename, bytes) {
  const name = String(filename ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/gu, '_').trim();
  const ext = name.split('.').at(-1).toLowerCase();
  must(name.includes('.') && name.length <= 128 && !name.startsWith('.') && Object.hasOwn(formats, ext),
    400, 'Choose a PDF, PNG, JPEG, TXT, CSV, DOCX, XLSX or PPTX file with a short filename.');
  const [type, prefix] = formats[ext];
  must(bytes.length && bytes.length <= totalLimit, 413, 'Attachments must be between 1 byte and 2 MB.');
  if (prefix) must(bytes.subarray(0, prefix.length / 2).toString('hex') === prefix, 400, 'File contents do not match the extension.');
  else must(!bytes.includes(0) && !bytes.toString('utf8').includes('\ufffd'), 400, 'Use UTF-8 for text or CSV attachments.');
  return { name, type, size: bytes.length };
}

// The S3 key is reconstructed from authenticated scope. Clients only know an opaque id.
function fileKey(slug, edition, id) {
  must(/^[a-z0-9-]{1,63}$/.test(slug) && /^(initial|20\d\d)$/.test(edition) &&
    typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id), 400, 'Invalid attachment.');
  return ['files', slug, edition, id].join('/');
}

export function createMailFiles(objects) {
  const local = new Map();
  async function put(slug, edition, filename, bytes) {
    const info = { ...validatedFile(filename, bytes), id: randomUUID() };
    const key = fileKey(slug, edition, info.id);
    if (objects) await objects.put(key, info, bytes);
    else local.set(key, { info, bytes });
    return info;
  }
  async function get(slug, edition, id, content) {
    const key = fileKey(slug, edition, id);
    const file = objects ? await objects.get(key, content) : local.get(key);
    return must(file, 404, 'Attachment unavailable.');
  }
  async function resolve({ slug, edition, attachments = [] }, content = false) {
    must(Array.isArray(attachments) && attachments.length <= 5, 400, 'Attach up to five files.');
    let total = 0;
    const result = [];
    for (const ref of attachments) {
      const { info, bytes } = await get(slug, edition, typeof ref === 'string' ? ref : ref?.id, content);
      total += info.size;
      must(total <= totalLimit, 413, 'The total attachment limit is 2 MB.');
      result.push(content ? { ...info, bytes } : info);
    }
    return result;
  }
  async function handle(mailbox, user, body, upload) {
    const { city } = await mailbox.access(user, body, !upload);
    const edition = body.edition ?? editionOf(city);
    if (upload) {
      must(typeof body.data === 'string' && body.data.length <= Math.ceil(totalLimit / 3) * 4,
        413, 'Attachments must be 2 MB or smaller.');
      const bytes = Buffer.from(body.data, 'base64');
      must(bytes.toString('base64') === body.data, 400, 'Invalid file encoding.');
      return put(city.slug, edition, body.name, bytes);
    }
    const { info, bytes } = await get(city.slug, edition, body.id, true);
    return { ...info, data: bytes.toString('base64') };
  }
  async function incoming(slug, edition, parts) {
    let total = 0, omitted = 0;
    const attachments = [];
    for (const file of parts) {
      const bytes = Buffer.from(file.content);
      if (!file.filename || attachments.length >= 5 || total + bytes.length > totalLimit) {
        omitted++;
        continue;
      }
      try {
        attachments.push(await put(slug, edition, file.filename, bytes));
        total += bytes.length;
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        omitted++;
      }
    }
    return { attachments, omitted };
  }
  return { handle, resolve, incoming };
}

export async function createMailBucket(Bucket) {
  if (!Bucket) throw new Error('Missing private mail storage.');
  const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } = await import('@aws-sdk/client-s3');
  const s3 = new S3Client({});
  return {
    async put(Key, info, Body) {
      await s3.send(new PutObjectCommand({ Bucket, Key, Body, ServerSideEncryption: 'AES256',
        ContentType: 'application/octet-stream', ContentDisposition: 'attachment',
        Metadata: { info: Buffer.from(JSON.stringify(info)).toString('base64') } }));
    },
    async get(Key, content) {
      try {
        const result = await s3.send(content ? new GetObjectCommand({ Bucket, Key }) : new HeadObjectCommand({ Bucket, Key }));
        const info = JSON.parse(Buffer.from(result.Metadata.info, 'base64').toString('utf8'));
        must(result.ContentLength === info.size && info.size <= totalLimit, 413, 'Invalid attachment size.');
        return { info, bytes: content ? Buffer.from(await result.Body.transformToByteArray()) : undefined };
      } catch (error) {
        if ([403, 404].includes(error.$metadata?.httpStatusCode)) return null;
        throw error;
      }
    },
    async raw(messageId) {
      const result = await s3.send(new GetObjectCommand({ Bucket, Key: 'incoming/' + messageId }));
      if (result.ContentLength > 12 * 1024 * 1024) {
        result.Body.destroy();
        return null;
      }
      return Buffer.from(await result.Body.transformToByteArray());
    },
  };
}
