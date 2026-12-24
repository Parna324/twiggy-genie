// Food-safety rules. Pure functions, used by search, cart, preview and order.

export const DIETS = ['jain', 'veg', 'eggetarian', 'nonveg']; // strictest first
export const HIGH_VALUE = 2000;

const dietAllows = {
  jain: (dish) => dish.kind === 'veg' && dish.jain,
  veg: (dish) => dish.kind === 'veg',
  eggetarian: (dish) => dish.kind !== 'nonveg',
  nonveg: () => true,
};

// The menu data labels only these. People use many other words for them.
const LABELLED = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'];
const SAME = {
  dairy: ['milk', 'lactose', 'paneer', 'cheese', 'butter', 'ghee', 'curd', 'cream'],
  gluten: ['wheat', 'maida'],
  peanut: ['groundnut', 'moongfali'],
  shellfish: ['prawn', 'shrimp', 'crab', 'lobster', 'seafood'],
  soy: ['soya', 'tofu', 'soybean'],
  tree_nut: ['cashew', 'cashew_nut', 'kaju', 'almond', 'badam', 'walnut', 'pistachio', 'pista', 'hazelnut'],
};
export function normaliseAllergen(raw) {
  const word = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/s$/, '');
  return Object.keys(SAME).find((label) => SAME[label].includes(word)) ?? word;
}
// "nut" is taken to mean every kind of nut, because guessing narrow is the unsafe mistake.
const labelsFor = (allergen) => (allergen === 'nut' ? ['peanut', 'tree_nut'] : [allergen]);

// Allergens the data cannot tell us about, for example fish or sesame.
export const unlabelled = (allergens) => allergens.filter((a) => !labelsFor(a).every((l) => LABELLED.includes(l)));

// A one-off request can make the profile stricter, never looser.
export function effectiveRules(user, extra = {}) {
  const diet = extra.diet && DIETS.indexOf(extra.diet) < DIETS.indexOf(user.diet) ? extra.diet : user.diet;
  const allergens = [...new Set([...user.allergens, ...(extra.avoid_allergens ?? [])].map(normaliseAllergen))];
  return { diet, allergens };
}

// Returns why the dish is not allowed, or null if it is fine.
export function whyBlocked(dish, { diet, allergens }) {
  const nameWords = dish.name.toLowerCase().split(/\W+/).map(normaliseAllergen);
  // The name is checked too, so "Fish Fry" is caught although fish is not a label.
  const clash = allergens.filter((a) => labelsFor(a).some((label) => dish.allergens.includes(label) || nameWords.includes(label)));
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
