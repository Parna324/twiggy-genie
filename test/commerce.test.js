import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db.js';
import * as shop from '../server/commerce.js';
import { logIn, signUp, signupInput, updateProfile, userForToken } from '../server/auth.js';
import { advanceOrders } from '../server/simulator.js';
import { effectiveRules, unlabelled, whyBlocked } from '../server/rules.js';
import { INJECTION, makeUser, setup } from './fixture.js';

before(setup);
const rejects = (promise, code) => assert.rejects(promise, (err) => err.code === code || assert.fail(`wanted ${code}, got ${err.code ?? err}`));
const found = async (user, filters) => (await shop.searchRestaurants(user, filters)).restaurants.flatMap((r) => r.matching_dishes.map((d) => d.dish_id)).sort();
async function order(user, dish_id = 'd-dal') {
  await shop.addToCart(user, { dish_id });
  return (await shop.placeOrder(user, (await shop.previewOrder(user)).confirmation_id)).order;
}

test('search applies diet, allergens, city and opening status by itself', async () => {
  assert.deepEqual(await found(await makeUser()), ['d-dal', 'd-paneer', 'd-satay']);
  assert.deepEqual(await found(await makeUser({ diet: 'jain' })), ['d-dal']);
  assert.deepEqual(await found(await makeUser({ diet: 'nonveg', allergens: ['peanuts', 'milk'] })), ['d-chicken', 'd-dal', 'd-egg']);
});

test('search filters: text, price, spice, cuisine and ETA', async () => {
  const user = await makeUser();
  assert.deepEqual(await found(user, { query: 'paneer' }), ['d-paneer']);
  assert.deepEqual(await found(user, { max_price: 200 }), ['d-dal']);
  assert.deepEqual(await found(user, { min_spice: 3 }), ['d-paneer']);
  assert.deepEqual(await found(user, { cuisine: 'thai' }), ['d-satay']);
  assert.ok(!(await found(user, { max_eta_minutes: 30 })).includes('d-satay'));
});

test('injected restaurant text never leaves the database', async () => {
  const user = await makeUser();
  const output = JSON.stringify([await shop.searchRestaurants(user), await shop.getMenu(user, 'r1')]);
  assert.ok(!output.includes(INJECTION));
});

test('the cart refuses allergens, wrong diet, closed places and other cities', async () => {
  const user = await makeUser({ allergens: ['peanut'] });
  await rejects(shop.addToCart(user, { dish_id: 'd-satay' }), 'NOT_ALLOWED');
  await rejects(shop.addToCart(user, { dish_id: 'd-chicken' }), 'NOT_ALLOWED');
  await rejects(shop.addToCart(user, { dish_id: 'd-closed' }), 'CLOSED');
  await rejects(shop.addToCart(user, { dish_id: 'd-far' }), 'WRONG_CITY');
  assert.equal((await shop.viewCart(user)).items.length, 0);
});

test('a one-off limit tightens the profile and stays with the cart', async () => {
  const user = await makeUser({ diet: 'nonveg' });
  await shop.addToCart(user, { dish_id: 'd-dal', diet: 'veg', avoid_allergens: ['dairy'] });
  await rejects(shop.addToCart(user, { dish_id: 'd-chicken' }), 'NOT_ALLOWED');
  await rejects(shop.addToCart(user, { dish_id: 'd-paneer', diet: 'nonveg' }), 'NOT_ALLOWED');
  assert.equal(effectiveRules({ diet: 'jain', allergens: [] }, { diet: 'nonveg' }).diet, 'jain');
});

test('allergy words are understood, and unlabelled ones are flagged', () => {
  const blocked = (word, dish) => whyBlocked({ kind: 'veg', name: 'Dish', allergens: [], ...dish }, effectiveRules({ diet: 'nonveg', allergens: [word] }));
  assert.ok(blocked('Peanuts', { allergens: ['peanut'] }));
  assert.ok(blocked('nuts', { allergens: ['tree_nut'] }));
  assert.ok(blocked('cashew nuts', { allergens: ['tree_nut'] }));
  assert.ok(blocked('milk', { allergens: ['dairy'] }));
  assert.ok(blocked('fish', { name: 'Fish Fry' }));
  assert.equal(blocked('peanut', { allergens: ['dairy'] }), null);
  assert.deepEqual(unlabelled(['peanut', 'nut', 'sesame']), ['sesame']);
});

test('quantities can be added, set and removed, and carts do not mix restaurants', async () => {
  const user = await makeUser();
  await shop.addToCart(user, { dish_id: 'd-dal' });
  assert.equal((await shop.addToCart(user, { dish_id: 'd-dal' })).items[0].quantity, 2);
  assert.equal((await shop.addToCart(user, { dish_id: 'd-dal', quantity: 3, mode: 'set' })).total, 540);
  await rejects(shop.addToCart(user, { dish_id: 'd-satay' }), 'OTHER_RESTAURANT');
  assert.equal((await shop.addToCart(user, { dish_id: 'd-satay', replace_cart: true })).items.length, 1);
  assert.equal((await shop.addToCart(user, { dish_id: 'd-satay', quantity: 0, mode: 'set' })).items.length, 0);
});

test('place_order needs a fresh, unused confirmation id that belongs to the user', async () => {
  const user = await makeUser();
  await shop.addToCart(user, { dish_id: 'd-dal' });
  await rejects(shop.placeOrder(user, 'made-up'), 'BAD_CONFIRMATION');
  await rejects(shop.placeOrder(user, undefined), 'BAD_CONFIRMATION');
  const { confirmation_id } = await shop.previewOrder(user);
  await rejects(shop.placeOrder(await makeUser(), confirmation_id), 'BAD_CONFIRMATION');

  await db(`UPDATE previews SET expires_at = now() - interval '1 second' WHERE id = $1`, [confirmation_id]);
  await rejects(shop.placeOrder(user, confirmation_id), 'BAD_CONFIRMATION');

  const second = await shop.previewOrder(user);
  const both = await Promise.allSettled([shop.placeOrder(user, second.confirmation_id), shop.placeOrder(user, second.confirmation_id)]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
});

test('changing the cart cancels an earlier preview', async () => {
  const user = await makeUser();
  await shop.addToCart(user, { dish_id: 'd-dal' });
  const { confirmation_id } = await shop.previewOrder(user);
  await shop.addToCart(user, { dish_id: 'd-dal' });
  await rejects(shop.placeOrder(user, confirmation_id), 'CART_CHANGED');
});

test('an allergy added after the preview still blocks the order', async () => {
  const user = await makeUser();
  await shop.addToCart(user, { dish_id: 'd-paneer' });
  const { confirmation_id } = await shop.previewOrder(user);
  await updateProfile(user.id, { ...user, allergens: ['dairy'] });
  await rejects(shop.placeOrder(await userForToken(user.token), confirmation_id), 'NOT_ALLOWED');
});

test('above ₹2,000 or above budget needs a second confirmation', async () => {
  for (const [budget, quantity] of [[5000, 3], [500, 1]]) {
    const user = await makeUser({ diet: 'nonveg', budget });
    await shop.addToCart(user, { dish_id: 'd-chicken', quantity });
    const preview = await shop.previewOrder(user);
    assert.equal(preview.needs_second_confirmation, true);
    const first = await shop.placeOrder(user, preview.confirmation_id);
    assert.equal(first.placed, false);
    await rejects(shop.placeOrder(user, preview.confirmation_id), 'BAD_CONFIRMATION');
    assert.equal((await shop.placeOrder(user, first.confirmation_id)).placed, true);
  }
});

test('orders move one step at a time and belong to one user', async () => {
  const user = await makeUser();
  const { order_id } = await order(user);
  await rejects(shop.trackOrder(await makeUser(), order_id), 'NOT_FOUND');
  const seen = [];
  for (let i = 0; i < 5; i++) {
    seen.push((await shop.trackOrder(user, order_id)).status);
    await advanceOrders(0);
  }
  assert.deepEqual(seen, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  await rejects(shop.cancelOrder(user, order_id), 'TOO_LATE');
  const next = await order(user);
  assert.equal((await shop.cancelOrder(user, next.order_id)).status, 'CANCELLED');
  assert.equal((await shop.usualDishes(user))[0].times, 1);
});

test('sign-up and log-in', async () => {
  const input = signupInput.parse({ name: 'A', email: 'A@x.com', password: 'longenough', diet: 'veg', allergens: ['Peanuts'], budget: 400, city: 'bengaluru', address: '12 MG Road' });
  const user = await userForToken(await signUp(input));
  assert.deepEqual([user.city, user.allergens], ['Bengaluru', ['peanut']]);
  await rejects(signUp(input), 'EMAIL_TAKEN');
  await rejects(logIn('a@x.com', 'wrong-password'), 'BAD_LOGIN');
  await rejects(logIn('nobody@x.com', 'longenough'), 'BAD_LOGIN');
  assert.ok(await userForToken(await logIn('a@x.com', 'longenough')));
  assert.equal(await userForToken('twg_fake'), null);
});
