import { newCitySlug } from './event.mjs';

// All mail identities come from approved city slugs, never a client-supplied From header.
export function cityMailAddress(slug) {
  try {
    return newCitySlug(slug) + '@awsday.org';
  } catch {
    return null;
  }
}

export function mailCity(recipient) {
  if (typeof recipient !== 'string') return null;
  const address = recipient.toLowerCase();
  const slug = address.split('@')[0];
  return cityMailAddress(slug) === address ? slug : null;
}
