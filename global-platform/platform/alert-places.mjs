import { Problem, text } from './event.mjs';

// Regions can overlap. A sponsor can follow Asia Pacific, for instance, while
// a speaker can select only Oceania. Keep country IDs stable across locales.
const africa = 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW IO KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TF TG TN TZ UG YT ZA ZM ZW';
const europe = 'AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM TR UA VA XK';
const pacific = 'AS AU CK FJ FM GU HM KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS';
const asia = 'AF AM AZ BD BN BT CC CN CX GE HK ID IN JP KG KH KP KR KZ LA LK MM MN MO MV MY NP PH PK SG TH TJ TL TM TW UZ VN';
const middleEast = 'AE BH CY IL IQ IR JO KW LB OM PS QA SA SY TR YE';
const caribbean = 'AG AI AW BB BL BQ BS CU CW DM DO GD GP HT JM KN KY LC MF MQ MS PR SX TC TT VC VG VI';
const central = 'BZ CR GT HN NI PA SV';
const south = 'AR BO BR BV CL CO EC FK GF GS GY PE PY SR UY VE';
const north = `BM CA GL MX PM US ${central} ${caribbean}`;
const regions = [
  ['africa', 'Africa', africa],
  ['americas', 'Americas', `${north} ${south}`],
  ['antarctica', 'Antarctica', 'AQ'],
  ['asia', 'Asia', `${asia} ${middleEast}`],
  ['asia-pacific', 'Asia Pacific (APAC)', `${asia} ${pacific}`],
  ['caribbean', 'Caribbean', caribbean],
  ['central-america', 'Central America', central],
  ['emea', 'EMEA (Europe, Middle East & Africa)', `${europe} ${middleEast} ${africa}`],
  ['europe', 'Europe', europe],
  ['latin-america', 'Latin America & the Caribbean', `MX ${central} ${caribbean} ${south}`],
  ['middle-east', 'Middle East', `EG ${middleEast}`],
  ['north-america', 'North America', north],
  ['oceania', 'Oceania', pacific],
  ['south-america', 'South America', south],
];
const countriesByRegion = new Map(regions.map(([id, , codes]) => [id, new Set(codes.split(' '))]));
const countries = new Set(regions.flatMap(([, , codes]) => codes.split(' ')));
const names = new Intl.DisplayNames('en', { type: 'region' });
export const alertPlaces = {
  regions: regions.map(([id, name]) => ({ id, name })),
  countries: [...countries].map(id => ({ id, name: names.of(id) })).sort((a, b) => a.name.localeCompare(b.name, 'en')),
};

// Ignore spacing, punctuation and Latin accents without dropping vowel
// signs from other scripts. Match complete names, never substrings.
function key(value) {
  return value.toLowerCase().normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').replace(/[\p{P}\s]/gu, '');
}

// Organizer requests store the country as free text.
const countryIds = new Map();
for (const { id, name } of alertPlaces.countries) {
  countryIds.set(key(id), id);
  countryIds.set(key(name.replace('&', 'and')), id);
  countryIds.set(key(name), id);
}
for (const [id, aliases] of Object.entries({
  AU: ['AUS'], BR: ['Brasil'], CA: ['CAN'], CI: ['Ivory Coast'], CZ: ['Czech Republic'], DE: ['Deutschland'],
  ES: ['España'], GB: ['UK', 'Great Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  HK: ['Hong Kong'], IN: ['IND'], IT: ['Italia'], JP: ['日本'], KR: ['Republic of Korea'],
  MM: ['Myanmar', 'Burma'], MO: ['Macao', 'Macau'], NL: ['Nederland', 'Holland'], NZ: ['NZL'],
  PS: ['Palestine'], TR: ['Turkey'], AE: ['UAE'], US: ['USA', 'United States of America', 'États-Unis'],
})) {
  for (const alias of aliases) countryIds.set(key(alias), id);
}

export function validateLocations(locations) {
  if (!Array.isArray(locations) || !locations.length || locations.length > 20) {
    throw new Problem(400, 'Choose between 1 and 20 locations.');
  }
  const unique = new Map();
  for (const place of locations) {
    const type = place?.type;
    if (type === 'any' && locations.length === 1) return [{ type }];
    if (type === 'city') {
      const name = text(place.name, 'city name', 100, true);
      if (!/\p{L}/u.test(name) || /[\p{Cc}<>]/u.test(name)) throw new Problem(400, 'Enter a valid city name.');
      const country = place.country;
      if (country !== undefined && country !== '' && !countries.has(country)) throw new Problem(400, 'Choose a valid country.');
      unique.set(`city:${key(name)}:${country || ''}`, country ? { type, name, country } : { type, name });
    } else if ((type === 'region' && countriesByRegion.has(place.id)) || (type === 'country' && countries.has(place.id))) {
      unique.set(type + ':' + place.id, { type, id: place.id });
    } else {
      throw new Problem(400, 'Choose specific locations or select worldwide on its own.');
    }
  }
  return [...unique.values()];
}

export function matchesLocation(locations, city) {
  const country = countryIds.get(key(city.country || ''));
  return locations.some(place => {
    if (place.type === 'any') return true;
    if (place.type === 'region') return countriesByRegion.get(place.id)?.has(country);
    if (place.type === 'country') return place.id === country;
    return place.type === 'city' && (!place.country || place.country === country) && key(place.name) === key(city.name);
  });
}
