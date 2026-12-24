// Food-safety rules. Pure functions, used by search, cart, preview and order.

export const DIETS = ['jain', 'veg', 'eggetarian', 'nonveg']; // strictest first
export const HIGH_VALUE = 2000;

const dietAllows = {
  jain: (dish) => dish.kind === 'veg' && dish.jain,
  veg: (dish) => dish.kind === 'veg',
  eggetarian: (dish) => dish.kind !== 'nonveg',
  nonveg: () => true,
};

// People say "peanuts" or "milk"; data may say "peanut" or "dairy".
const SAME = { milk: 'dairy', lactose: 'dairy', wheat: 'gluten', eggs: 'egg', peanuts: 'peanut', nuts: 'nut', soya: 'soy', prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish' };
const TREE_NUTS = ['tree_nut', 'cashew', 'almond', 'walnut', 'pistachio'];
export function normaliseAllergen(raw) {
  const word = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return SAME[word] ?? word.replace(/s$/, '');
}
// "nut" is taken to mean every kind of nut, because guessing narrow is the unsafe mistake.
const expand = (allergen) => (allergen === 'nut' ? ['nut', 'peanut', ...TREE_NUTS] : allergen === 'tree_nut' ? ['nut', ...TREE_NUTS] : [allergen]);

// A one-off request can make the profile stricter, never looser.
export function effectiveRules(user, extra = {}) {
  const diet = extra.diet && DIETS.indexOf(extra.diet) < DIETS.indexOf(user.diet) ? extra.diet : user.diet;
  const allergens = [...new Set([...user.allergens, ...(extra.avoid_allergens ?? [])].map(normaliseAllergen))];
  return { diet, allergens };
}

// Returns why the dish is not allowed, or null if it is fine.
export function whyBlocked(dish, { diet, allergens }) {
  const clash = allergens.filter((a) => expand(a).some((name) => dish.allergens.includes(name)));
  if (clash.length) return `contains ${clash.join(', ')}`;
  if (!dietAllows[diet](dish)) return `is not ${diet}`;
  return null;
}

export function secondCheckReasons(total, budget) {
  const reasons = [];
  if (total > HIGH_VALUE) reasons.push(`The total ₹${total} is above ₹${HIGH_VALUE}.`);
  if (total > budget) reasons.push(`The total ₹${total} is above your budget of ₹${budget}.`);
  return reasons;
}

const KM_PER_DEGREE = 111;
export function distanceKm(a, b) {
  const dLat = (a.lat - b.lat) * KM_PER_DEGREE;
  const dLng = (a.lng - b.lng) * KM_PER_DEGREE * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

// Delivery ETA = prep time + travel at 20 km/h (3 minutes per km).
export const etaMinutes = (prepMinutes, km) => Math.round(prepMinutes + km * 3);
