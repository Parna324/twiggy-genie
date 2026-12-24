import { db } from './db.js';

async function insertAll(table, columns, rows) {
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200);
    const marks = batch.map((_, r) => `(${columns.map((_, c) => `$${r * columns.length + c + 1}`)})`);
    const updates = columns.slice(1).map((c) => `${c} = EXCLUDED.${c}`);
    await db(`INSERT INTO ${table} (${columns}) VALUES ${marks} ON CONFLICT (id) DO UPDATE SET ${updates}`,
      batch.flatMap((row) => columns.map((c) => row[c])));
  }
}

// Safe to run on every start: existing rows are updated, not duplicated.
export async function loadCatalogue(restaurants, dishes) {
  await insertAll('restaurants', ['id', 'name', 'city', 'area', 'lat', 'lng', 'cuisines', 'rating', 'description', 'is_open'], restaurants);
  await insertAll('dishes', ['id', 'restaurant_id', 'name', 'cuisine', 'kind', 'jain', 'spice', 'allergens', 'price', 'prep_minutes', 'rating', 'available'], dishes);
}
