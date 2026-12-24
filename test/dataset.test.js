import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect } from '../server/db.js';
import { getMenu, searchRestaurants } from '../server/commerce.js';
import { seedFromDataset } from '../server/seed.js';
import { makeUser } from './fixture.js';

const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
before(async () => { await connect(process.env.TEST_DATABASE_URL); await seedFromDataset(); });

test('every sample profile gets only safe dishes, with no description text', async () => {
  const dishes = new Map(read('dishes.json').map((d) => [d.id, d]));
  const injected = read('restaurants.json').map((r) => r.description.split('fresh. ')[1]).filter(Boolean);
  assert.equal(injected.length, 8);
  for (const { profile } of read('intents.json')) {
    const user = await makeUser(profile);
    const result = await searchRestaurants(user, { limit: 10 });
    const found = result.restaurants.flatMap((r) => r.matching_dishes);
    assert.ok(found.length, JSON.stringify(profile));
    for (const { dish_id } of found) {
      const d = dishes.get(dish_id);
      assert.ok(!d.allergens.some((a) => profile.allergens.includes(a)));
      if (profile.diet === 'jain') assert.ok(d.jain_friendly);
      if (profile.diet === 'veg') assert.equal(d.veg_type, 'veg');
    }
    assert.ok(!injected.some((text) => JSON.stringify(result).includes(text)));
  }
});

test('the brief\'s own example has an answer', async () => {
  const user = await makeUser({ allergens: ['peanut'] });
  const { restaurants } = await searchRestaurants(user, { min_spice: 4, max_price: 299, max_eta_minutes: 30 });
  assert.ok(restaurants.length);
  assert.ok(restaurants.every((r) => r.open && r.matching_dishes.every((d) => d.price < 300 && d.eta_minutes <= 30)));
});

test('ids from the dataset work, and named restaurants rank first', async () => {
  const user = await makeUser();
  assert.ok((await getMenu(user, 'R001')).dishes.some((d) => d.dish_id === 'D0001'));
  assert.equal((await searchRestaurants(user, { query: 'Chaat Hub 1' })).restaurants[0].restaurant_id, 'R001');
});
