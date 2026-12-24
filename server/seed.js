import { readFileSync } from 'node:fs';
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
  await insertAll('restaurants', ['id', 'name', 'city', 'lat', 'lng', 'cuisine', 'rating', 'description', 'open_hours', 'is_open'], restaurants);
  await insertAll('dishes', ['id', 'restaurant_id', 'name', 'kind', 'jain', 'spice', 'allergens', 'price', 'prep_minutes', 'rating', 'available'], dishes);
}

export async function seedFromDataset() {
  const read = (file) => JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));
  await loadCatalogue(read('restaurants.json'), read('dishes.json').map((d) => ({
    ...d, kind: d.veg_type, jain: d.jain_friendly, spice: d.spice_level, available: true,
  })));
}
