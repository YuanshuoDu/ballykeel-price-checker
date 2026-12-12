// First match wins. Keep specific phrases ahead of broader words, especially
// "cabin air filter" before "air filter" and "gearbox oil filter" before "oil".
const rules = [
  ['Brakes', 'Brake pads', /\bbrake (?:disc )?pads?\b/],
  ['Brakes', 'Brake discs', /\bbrake (?:dis[ck]s?|rotors?)\b/],
  ['Brakes', 'Brake calipers', /\bcall?ipers?\b/],
  ['Brakes', 'Brake shoes', /\bbrake shoes?\b/],

  ['Filters', 'Cabin filters', /\b(?:cabin|pollen|air ?con(?:ditioning)?|a ?c)(?: air)? filters?\b/],
  ['Filters', 'Air filters', /\bair filters?\b/],
  ['Filters', 'Transmission filters', /\b(?:gear ?box|transmission|atf)(?: oil| fluid)? filters?\b/],
  ['Filters', 'Oil filters', /\boil filters?\b/],
  ['Filters', 'Fuel filters', /\b(?:fuel|diesel|petrol) filters?\b/],
  ['Filters', 'Other filters', /\bfilters?\b/],

  ['Electrical', 'Batteries', /\bbatter(?:y|ies)\b/],
  ['Electrical', 'Bulbs', /\bbulbs?\b/],
  ['Electrical', 'Spark plugs', /\bspark plugs?\b/],
  ['Electrical', 'Alternators', /\balternators?\b/],
  ['Electrical', 'Starter motors', /\bstarters?\b/],
  ['Electrical', 'Headlamps', /\bhead(?:lamps?|lights?)\b/],
  ['Electrical', 'Fuses', /\bfuses?\b/],

  ['Engine', 'Timing belts', /\b(?:timing |cam ?)belts?\b/],
  ['Engine', 'Auxiliary belts', /\b(?:aux(?:iliary)?|drive|serpentine|fan) belts?\b/],
  ['Engine', 'Water pumps', /\bwater pumps?\b/],
  ['Engine', 'Coolants', /\b(?:coolants?|antifreeze)\b/],
  ['Engine', 'Radiators', /\bradiators?\b/],

  ['Exhaust', 'Exhaust clamps', /\bexhaust (?:pipe )?clamps?\b/],
  ['Exhaust', 'Silencers', /\b(?:silencers?|mufflers?)\b/],
  ['Exhaust', 'Exhaust mounts', /\bexhaust (?:mount(?:ing)?s?|hangers?|rubbers?)\b/],

  ['Suspension', 'Shock absorbers', /\bshock absorbers?\b/],
  ['Suspension', 'Coil springs', /\bcoil springs?\b/],
  ['Suspension', 'Ball joints', /\bball joints?\b/],
  ['Suspension', 'Control arms', /\b(?:control arms?|wishbones?)\b/],
  ['Suspension', 'Tie rod ends', /\b(?:tie|track) rod ends?\b/],

  ['Transmission', 'Clutch kits', /\bclutch kits?\b/],
  ['Transmission', 'Gearbox mounts', /\bgear ?box mount(?:ing)?s?\b/],
  ['Transmission', 'Flywheels', /\bflywheels?\b/],
  ['Transmission', 'Gear oils', /\b(?:(?:gear(?: ?box)?|transmission) (?:oils?|fluids?)|atf)\b/],

  ['Wipers', 'Wiper motors', /\bwiper motors?\b/],
  ['Wipers', 'Wiper blades', /\bwipers?\b/],

  ['Brakes', 'Other brake parts', /\b(?:brakes?|braking)\b/],
  ['Exhaust', 'Other exhaust parts', /\bexhaust\b/],
  ['Suspension', 'Other suspension parts', /\b(?:suspension|springs?|tie rods?)\b/],
  ['Transmission', 'Other transmission parts', /\b(?:clutch(?:es)?|gear ?box|transmission)\b/],
  ['Engine', 'Engine oils', /\b(?:engine|motor) oils?\b|^oil(?:$| \d+w)/],
  ['Engine', 'Other engine parts', /\b(?:engine|timing|belts?)\b/],
  ['Other', 'Other parts', /.*/],
] as const;

export type Category = typeof rules[number][0];
export const categories: readonly Category[] = [...new Set(rules.map(([category]) => category))];
export const typesByCategory = Object.fromEntries<readonly string[]>(categories.map(category => [
  category, rules.filter(([name]) => name === category).map(([, label]) => label),
] as const)) as Record<Category, readonly string[]>;

function normalise(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

export const makes: readonly string[] = [
  'Audi', 'BMW', 'Citroën', 'Dacia', 'Fiat', 'Ford', 'Honda', 'Hyundai', 'Kia', 'Land Rover',
  'Mazda', 'Mercedes-Benz', 'Mitsubishi', 'Nissan', 'Opel', 'Peugeot', 'Renault', 'Skoda',
  'Suzuki', 'Toyota', 'Vauxhall', 'Volkswagen', 'Volvo',
];
const names = new Map(makes.map(make => [normalise(make), make]));
names.set('vw', 'Volkswagen');
names.set('mercedes', 'Mercedes-Benz');
const makePattern = new RegExp(`\\b(?:${[...names.keys()].join('|')})\\b`);

// The first make mentioned in a listing is only a browsing hint.
export function classify(description: string): { category: Category; partType: string; make: string } {
  const text = normalise(description);
  const [category, partType] = rules.find(([, , pattern]) => pattern.test(text))!;
  const make = names.get(text.match(makePattern)?.[0] ?? '') ?? '';
  return { category, partType, make };
}
