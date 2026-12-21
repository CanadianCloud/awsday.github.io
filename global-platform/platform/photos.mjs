import { randomUUID } from 'node:crypto';
import { citySlug } from './event.mjs';
import { checkEdition, cityKey, editionOf, must, permissionsOf } from './editions.mjs';

const jpegPrefix = 'data:image/jpeg;base64,';
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);

export function createPhotos({ store, getPublicEvent, getOrganizer, publicDomain, auth, participants }) {
  const imageUrl = (slug, id) => `https://${slug}.${publicDomain}/photos/${id}.jpg`;
  async function editor(user, slug) {
    const access = await getOrganizer(citySlug(slug), user);
    must(permissionsOf(access.member).includes('website'), 403, 'Website access is required for images.');
    return access;
  }

  // Images use separate bounded records, so a full carousel never enters a single event record.
  async function upload(user, body) {
    const { member, city, guards, applicationId } = body.id
      ? await participants.uploadedBy(user, body)
      : await editor(user, body.slug);
    checkEdition(city, body);
    const input = body.data;
    must(typeof input === 'string' && input.startsWith(jpegPrefix), 400, 'Choose a JPEG image.');
    const image = Buffer.from(input.slice(jpegPrefix.length), 'base64');
    must(image.length <= 270_000, 413, 'The photo is too large.');
    must(image.length >= 10 && image.readUIntBE(0, 3) === 0xffd8ff && image.readUInt16BE(image.length - 2) === 0xffd9 &&
      image.toString('base64') === input.slice(jpegPrefix.length), 400, 'Choose a valid JPEG image.');
    await auth.takeLimit('photo', city.slug + '/' + member.email, applicationId ? 20 : 180);
    const id = randomUUID();
    await store.write({ pk: cityKey(city.slug), sk: 'PHOTO#' + id, version: null,
      item: { image, edition: editionOf(city), applicationId, createdAt: new Date().toISOString() } }, ...guards);
    return { url: imageUrl(city.slug, id) };
  }

  async function preview(user, slug, id, year) {
    citySlug(slug);
    const row = validId(id) && await store.get(cityKey(slug), 'PHOTO#' + id);
    if (row?.applicationId) {
      await participants.access(user, { slug, id: row.applicationId, edition: row.edition }, year, row.edition);
      return row.image;
    }
    const { city } = await editor(user, slug);
    return must(row && row.edition === editionOf(city) && row.image, 404, 'Photo not found.');
  }

  function included(event, url) {
    return event?.photos?.some(p => p.url === url) || event?.speakers?.some(p => p.photoUrl === url) ||
      event?.sponsors?.some(p => p.logoUrl === url);
  }

  async function getPhoto(slug, id) {
    if (!validId(id)) return null;
    const current = await getPublicEvent(slug);
    const url = imageUrl(slug, id);
    if (!included(current?.event, url)) {
      const row = await store.get(cityKey(slug), 'PHOTO#' + id);
      if (!row) return null;
      // Old photos remain available only when visible in an archived public snapshot.
      const archives = await store.list(cityKey(slug), 'ARCHIVE#');
      const archive = archives.find(a => a.published && a.edition === row.edition);
      if (!archive) return null;
      const page = await store.get(cityKey(slug), 'PUBLIC_ARCHIVE#' + archive.year);
      return included(page?.event, url) ? row.image : null;
    }
    return (await store.get(cityKey(slug), 'PHOTO#' + id))?.image ?? null;
  }

  return { upload, preview, getPhoto };
}
