import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Problem } from '../platform/event.mjs';
import { alertPlaces, matchesLocation, validateLocations } from '../platform/alert-places.mjs';

const region = id => ({ type: 'region', id });
const country = id => ({ type: 'country', id });
const city = (name, country) => ({ type: 'city', name, country });
const worldwide = { type: 'any' };

test('every country and region can be selected and country labels match organizer entries', () => {
  assert.equal(alertPlaces.countries.length, 250);
  for (const { id, name } of alertPlaces.countries) {
    const saved = validateLocations([country(id)]);
    assert.equal(matchesLocation(saved, { country: name }), true, name);
    assert.equal(matchesLocation(saved, { country: id }), true, id);
  }
  for (const { id } of alertPlaces.regions) {
    const saved = validateLocations([region(id)]);
    assert.ok(alertPlaces.countries.some(place => matchesLocation(saved, { country: place.id })), id);
  }
});

test('city alerts accept future locations and distinguish cities of the same name by country', () => {
  const saved = validateLocations([city('  São Paulo  ', 'BR'), city('Victoria', 'CA'), city('東京')]);
  assert.equal(saved[0].name, 'São Paulo');
  assert.equal(matchesLocation(saved, { name: 'Sao-Paulo', country: 'Brasil' }), true);
  assert.equal(matchesLocation(saved, { name: 'VICTORIA', country: 'Canada' }), true);
  assert.equal(matchesLocation(saved, { name: 'Victoria', country: 'Seychelles' }), false);
  assert.equal(matchesLocation(saved, { name: 'Victoria' }), false);
  assert.equal(matchesLocation(saved, { name: 'Greater Victoria', country: 'CA' }), false);
  assert.equal(matchesLocation(saved, { name: '東京' }), true);
  assert.equal(matchesLocation([city('St. John’s')], { name: 'St Johns' }), true);
  assert.equal(matchesLocation([city('पुणे')], { name: 'पुण' }), false);
});

test('country aliases and overlapping market regions match any selected location, without guessing missing country data', () => {
  const saved = validateLocations([country('GB'), country('US'), region('asia-pacific'), city('Montreal')]);
  for (const entry of ['UK', 'England', 'U.S.A.', 'United States of America', 'AUS', 'Japan', 'NZ', 'Singapore']) {
    assert.equal(matchesLocation(saved, { name: 'City', country: entry }), true, entry);
  }
  assert.equal(matchesLocation(saved, { name: 'Montréal', country: 'Canada' }), true);
  assert.equal(matchesLocation(saved, { name: 'Toronto', country: 'Canada' }), false);
  assert.equal(matchesLocation(saved, { name: 'London', country: '' }), false);
  assert.equal(matchesLocation([worldwide], { name: 'London' }), true);
  assert.equal(matchesLocation([region('emea')], { country: 'UAE' }), true);
  assert.equal(matchesLocation([region('north-america')], { country: 'CA' }), true);
  assert.equal(matchesLocation([region('oceania')], { country: 'Japan' }), false);
});

test('reject malformed, overbroad and oversized selections and remove duplicate locations', () => {
  for (const locations of [
    undefined, 'worldwide', [], [null], [{}], [worldwide, city('Sydney')], [country('ZZ')], [region('unknown')],
    [city('  ')], [city('A\nB')], [city('A'.repeat(101))], [city('Sydney', 'zz')], [city('Sydney', false)],
    [city('123')], [country(['AU'])], Array.from({ length: 21 }, () => country('AU')),
  ]) {
    assert.throws(() => validateLocations(locations), error => error instanceof Problem && error.status === 400);
  }
  assert.deepEqual(validateLocations([worldwide]), [worldwide]);
  assert.deepEqual(validateLocations([city('Osaka'), city('OSAKA'), country('AU'), country('AU')]),
    [{ type: 'city', name: 'OSAKA' }, country('AU')]);
});
