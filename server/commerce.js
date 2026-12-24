// The Twiggy Commerce API. The REST routes and the MCP tools both call these
// functions, so every rule below applies however an order arrives.
import { randomBytes } from 'node:crypto';
import { db, tx } from './db.js';
import { AppError } from './errors.js';
import { distanceKm, effectiveRules, etaMinutes, secondCheckReasons, unlabelled, whyBlocked } from './rules.js';

const PREVIEW_MINUTES = 10;
const newId = (prefix, bytes = 12) => `${prefix}_${randomBytes(bytes).toString('base64url')}`;

// Restaurant descriptions are left out on purpose. They are untrusted text, and
// what never reaches the model cannot give it instructions.
const publicDish = (d) => ({
  dish_id: d.id, name: d.name, type: d.kind, jain_friendly: d.jain, spice_level: d.spice,
  allergens: d.allergens, price: d.price, prep_minutes: d.prep_minutes, rating: d.rating,
});

const wordsOf = (s) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
// Words that describe the request, not a dish.
const FILLER = new Set(wordsOf('a an the and or for with of in from some something food dish meal lunch dinner breakfast snack restaurant order nice good spicy mild cheap'));

export async function searchRestaurants(user, f = {}) {
  const rules = effectiveRules(user, f);
  const rows = await db(
    `SELECT d.*, r.name AS r_name, r.lat, r.lng, r.cuisine, r.rating AS r_rating, r.is_open, r.open_hours
     FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     WHERE lower(r.city) = lower($1) AND d.available AND ($2::bool OR r.is_open)
       AND ($3::int IS NULL OR d.price <= $3) AND ($4::float8 IS NULL OR r.rating >= $4)
       AND ($5::int IS NULL OR d.spice >= $5) AND ($6::int IS NULL OR d.spice <= $6)
       AND (NOT $7::bool OR d.kind = 'veg')`,
    [user.city, f.include_closed ?? false, f.max_price ?? null, f.min_rating ?? null, f.min_spice ?? null, f.max_spice ?? null, f.veg_only ?? false],
  );

  const wanted = [...new Set(wordsOf(f.query ?? ''))].filter((w) => !FILLER.has(w));
  const cuisine = f.cuisine && wordsOf(f.cuisine).join(' ');
  const found = new Map();
  for (const row of rows) {
    if (cuisine && wordsOf(row.cuisine).join(' ') !== cuisine) continue;
    if (whyBlocked(row, rules)) continue;
    const eta = etaMinutes(row.prep_minutes, distanceKm(user, row));
    if (f.max_eta_minutes && eta > f.max_eta_minutes) continue;

    const dishWords = wordsOf(row.name);
    const placeWords = wordsOf(`${row.r_name} ${row.cuisine}`);
    const score = wanted.reduce((n, w) => n + (dishWords.includes(w) ? 2 : placeWords.includes(w) ? 1 : 0), 0);
    if (wanted.length && !score) continue;

    if (!found.has(row.restaurant_id)) {
      found.set(row.restaurant_id, {
        restaurant_id: row.restaurant_id, name: row.r_name, cuisine: row.cuisine,
        rating: row.r_rating, open: row.is_open, open_hours: row.open_hours, score: 0, dishes: [],
      });
    }
    const place = found.get(row.restaurant_id);
    place.score = Math.max(place.score, score);
    place.dishes.push({ ...publicDish(row), eta_minutes: eta, score });
  }

  const best = (a, b) => b.score - a.score || b.rating - a.rating;
  const restaurants = [...found.values()].sort(best).slice(0, f.limit ?? 5).map(({ score, dishes, ...place }) => ({
    ...place,
    matching_dishes: dishes.sort(best).slice(0, 4).map(({ score: _, ...dish }) => dish),
  }));
  return { restaurants, applied: { city: user.city, ...rules, not_labelled: unlabelled(rules.allergens) } };
}

export async function getMenu(user, restaurantId) {
  const [place] = await db('SELECT * FROM restaurants WHERE id = $1', [restaurantId]);
  if (!place) throw new AppError('NOT_FOUND', 'No restaurant has that id. Use search_restaurants to find one.', 404);
  const rules = effectiveRules(user);
  const km = distanceKm(user, place);
  const dishes = [];
  const blocked = [];
  for (const d of await db('SELECT * FROM dishes WHERE restaurant_id = $1 AND available ORDER BY rating DESC', [restaurantId])) {
    const reason = whyBlocked(d, rules);
    if (reason) blocked.push({ name: d.name, reason });
    else dishes.push({ ...publicDish(d), eta_minutes: etaMinutes(d.prep_minutes, km) });
  }
  return { restaurant_id: place.id, name: place.name, city: place.city, cuisine: place.cuisine, rating: place.rating, open: place.is_open, open_hours: place.open_hours, dishes, not_suitable_for_you: blocked };
}

async function readCart(q, user) {
  const [cart] = await q('SELECT * FROM carts WHERE user_id = $1', [user.id]);
  const items = await q('SELECT d.*, c.quantity FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1 ORDER BY d.name', [user.id]);
  const [place] = items.length ? await q('SELECT * FROM restaurants WHERE id = $1', [cart.restaurant_id]) : [];
  return { cart, items, place };
}

function describeCart(user, { cart, items, place }) {
  if (!items.length) return { restaurant: null, items: [], total: 0, eta_minutes: 0, warnings: [] };
  const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
  const rules = effectiveRules(user, cart);
  const warnings = secondCheckReasons(total, user.budget);
  const unknown = unlabelled(rules.allergens);
  if (unknown.length) warnings.push(`Our menus don't label ${unknown.join(', ')}. Check with the restaurant before ordering.`);
  for (const i of items) {
    const reason = whyBlocked(i, rules);
    if (reason) warnings.push(`${i.name} ${reason}. Remove it before ordering.`);
  }
  return {
    restaurant: { restaurant_id: place.id, name: place.name, open: place.is_open },
    items: items.map((i) => ({ dish_id: i.id, name: i.name, quantity: i.quantity, price: i.price, line_total: i.price * i.quantity })),
    total,
    eta_minutes: etaMinutes(Math.max(...items.map((i) => i.prep_minutes)), distanceKm(user, place)),
    warnings,
  };
}

export const viewCart = async (user) => describeCart(user, await readCart(db, user));

export async function addToCart(user, input) {
  const { dish_id, quantity = 1, mode = 'add', replace_cart = false } = input;
  return tx(async (q) => {
    await q('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
    const [cart] = await q('SELECT * FROM carts WHERE user_id = $1 FOR UPDATE', [user.id]);
    const current = await q('SELECT dish_id, quantity FROM cart_items WHERE user_id = $1', [user.id]);
    const bump = () => q('UPDATE carts SET version = version + 1 WHERE user_id = $1', [user.id]);

    if (mode === 'set' && quantity === 0) {
      await q('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [user.id, dish_id]);
      await bump();
      return describeCart(user, await readCart(q, user));
    }
    if (quantity < 1) throw new AppError('BAD_QUANTITY', 'Use quantity 1 or more. To remove a dish, use mode "set" with quantity 0.');

    const [dish] = await q('SELECT d.*, r.city, r.is_open, r.name AS r_name FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1', [dish_id]);
    if (!dish) throw new AppError('NOT_FOUND', 'No dish has that id. Use search_restaurants or get_menu.', 404);

    // Limits for this order last until the cart is emptied or replaced.
    const starting = replace_cart || current.length === 0;
    const kept = starting ? {} : cart;
    const extra = {
      diet: effectiveRules({ diet: input.diet ?? 'nonveg', allergens: [] }, { diet: kept.diet }).diet,
      avoid_allergens: [...(kept.avoid_allergens ?? []), ...(input.avoid_allergens ?? [])],
    };
    const reason = whyBlocked(dish, effectiveRules(user, extra));
    if (reason) throw new AppError('NOT_ALLOWED', `${dish.name} ${reason}, so it can't be added. Suggest a different dish.`);
    if (dish.city !== user.city) throw new AppError('WRONG_CITY', `${dish.r_name} doesn't deliver to ${user.city}.`);
    if (!dish.is_open) throw new AppError('CLOSED', `${dish.r_name} is closed right now.`);
    if (!dish.available) throw new AppError('UNAVAILABLE', `${dish.name} is not available right now.`);
    if (!starting && cart.restaurant_id !== dish.restaurant_id) {
      throw new AppError('OTHER_RESTAURANT', 'The cart has dishes from another restaurant. Ask the user before using replace_cart: true.');
    }

    if (replace_cart) await q('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    const had = replace_cart ? 0 : (current.find((i) => i.dish_id === dish_id)?.quantity ?? 0);
    const next = mode === 'set' ? quantity : had + quantity;
    if (next > 20) throw new AppError('BAD_QUANTITY', 'The limit is 20 of one dish.');

    await q('UPDATE carts SET restaurant_id = $2, diet = $3, avoid_allergens = $4 WHERE user_id = $1', [user.id, dish.restaurant_id, extra.diet, extra.avoid_allergens]);
    await q('INSERT INTO cart_items VALUES ($1, $2, $3) ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3', [user.id, dish_id, next]);
    await bump();
    return describeCart(user, await readCart(q, user));
  });
}

// Re-checks everything, because the profile, menu or opening status may have
// changed since the dish was added.
function assertOrderable(user, { cart, items, place }) {
  if (!items.length) throw new AppError('EMPTY_CART', 'The cart is empty.');
  if (place.city !== user.city) throw new AppError('WRONG_CITY', `${place.name} doesn't deliver to ${user.city}.`);
  if (!place.is_open) throw new AppError('CLOSED', `${place.name} is closed right now.`);
  const rules = effectiveRules(user, cart);
  for (const i of items) {
    const reason = whyBlocked(i, rules);
    if (reason) throw new AppError('NOT_ALLOWED', `${i.name} ${reason}. Remove it before ordering.`);
    if (!i.available) throw new AppError('UNAVAILABLE', `${i.name} is not available right now.`);
  }
}

async function createPreview(q, user, version, total, secondCheck) {
  const id = newId('conf', 18);
  const [row] = await q(
    `INSERT INTO previews (id, user_id, cart_version, total, second_check, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '${PREVIEW_MINUTES} minutes') RETURNING expires_at`,
    [id, user.id, version, total, secondCheck],
  );
  return { confirmation_id: id, expires_at: row.expires_at.toISOString() };
}

export async function previewOrder(user, { max_total } = {}) {
  const state = await readCart(db, user);
  assertOrderable(user, state);
  const summary = describeCart(user, state);
  if (max_total && summary.total > max_total) {
    throw new AppError('OVER_LIMIT', `The total ₹${summary.total} is over the ₹${max_total} the user asked for. Find something within ₹${max_total}, or tell the user and ask for a new limit.`);
  }
  const reasons = secondCheckReasons(summary.total, user.budget);
  return {
    ...summary,
    address: user.address,
    ...(await createPreview(db, user, state.cart.version, summary.total, reasons.length > 0)),
    needs_second_confirmation: reasons.length > 0,
  };
}

export async function placeOrder(user, confirmationId) {
  return tx(async (q) => {
    await q('SELECT 1 FROM carts WHERE user_id = $1 FOR UPDATE', [user.id]);
    // One statement checks and spends the id, so two calls at once cannot both succeed.
    const [preview] = await q(
      `UPDATE previews SET used_at = now()
       WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now() RETURNING *`,
      [String(confirmationId ?? ''), user.id],
    );
    if (!preview) throw new AppError('BAD_CONFIRMATION', 'That confirmation id is not valid, has expired or was already used. Call preview_order and ask the user again.');

    const state = await readCart(q, user);
    assertOrderable(user, state);
    const summary = describeCart(user, state);
    if (state.cart.version !== preview.cart_version || summary.total !== preview.total) {
      throw new AppError('CART_CHANGED', 'The cart changed after the preview. Call preview_order and ask the user again.');
    }

    if (preview.second_check) {
      return {
        placed: false,
        message: `${secondCheckReasons(summary.total, user.budget).join(' ')} Ask the user to confirm once more, then call place_order with this new confirmation_id.`,
        ...(await createPreview(q, user, preview.cart_version, summary.total, false)),
      };
    }

    const id = newId('ord', 6);
    await q('INSERT INTO orders (id, user_id, restaurant_id, items, total, address, eta_minutes, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, user.id, state.place.id, JSON.stringify(summary.items), summary.total, user.address, summary.eta_minutes, 'PLACED']);
    await q('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    await q(`UPDATE carts SET version = version + 1, restaurant_id = NULL, diet = NULL, avoid_allergens = '{}' WHERE user_id = $1`, [user.id]);
    return { placed: true, message: 'Order placed.', order: await readOrder(q, user, id) };
  });
}

async function readOrder(q, user, orderId) {
  const [o] = await q(
    `SELECT o.*, r.name AS restaurant FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT 1`,
    [user.id, orderId ?? null],
  );
  if (!o) throw new AppError('NOT_FOUND', orderId ? 'You have no order with that id.' : 'You have no orders yet.', 404);
  return { order_id: o.id, restaurant: o.restaurant, items: o.items, total: o.total, address: o.address, status: o.status, eta_minutes: o.eta_minutes, placed_at: o.placed_at.toISOString() };
}

export const trackOrder = (user, orderId) => readOrder(db, user, orderId);

export async function cancelOrder(user, orderId) {
  const [row] = await db(
    `UPDATE orders SET status = 'CANCELLED', status_at = now()
     WHERE id = $1 AND user_id = $2 AND status IN ('PLACED', 'ACCEPTED') RETURNING id`,
    [orderId, user.id],
  );
  const order = await readOrder(db, user, orderId);
  if (!row) throw new AppError('TOO_LATE', `This order is ${order.status}. Orders can be cancelled only before the kitchen starts preparing.`);
  return order;
}

// Preference memory: what this user orders most.
export const usualDishes = (user) => db(
  `SELECT i->>'dish_id' AS dish_id, i->>'name' AS name, r.name AS restaurant, r.id AS restaurant_id, count(*)::int AS times
   FROM orders o JOIN restaurants r ON r.id = o.restaurant_id, jsonb_array_elements(o.items) i
   WHERE o.user_id = $1 AND o.status <> 'CANCELLED' GROUP BY 1, 2, 3, 4 ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`,
  [user.id],
);
