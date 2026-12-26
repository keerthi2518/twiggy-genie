// All business rules live here. The REST API, the MCP server and the tests call these functions,
// so there is exactly one place where an order can be created.
import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { travelMinutes, isOpen } from './geo.js';
import { effectiveRules, blockReason } from './guardrails.js';

export class CommerceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const fail = (code, message) => { throw new CommerceError(code, message); };

const publicDish = (d) => ({
  dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, rating: Math.round(d.rating * 10) / 10, prep_minutes: d.prep_minutes,
});

// Restaurant descriptions are deliberately never returned: they are untrusted free text,
// and some contain prompt injections.
const publicRestaurant = (r, user) => ({
  restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
  rating: Math.round(r.rating * 10) / 10, price_band: r.price_band, is_open: isOpen(r),
  travel_minutes: travelMinutes(r, user),
});

export async function searchRestaurants(db, user, filters = {}) {
  const rules = effectiveRules(user, filters);
  const city = filters.city || user.city;
  const restaurants = await db.query('SELECT * FROM restaurants WHERE lower(city) = lower($1)', [city]);
  const dishes = await db.query(
    'SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE lower(r.city) = lower($1)', [city]);

  const byRestaurant = Map.groupBy(dishes, (d) => d.restaurant_id);
  const query = filters.query?.trim().toLowerCase();
  const results = [];

  for (const r of restaurants) {
    if (!isOpen(r)) continue;
    if (filters.cuisine && r.cuisine.toLowerCase() !== filters.cuisine.toLowerCase()) continue;
    if (filters.min_rating && r.rating < filters.min_rating - 0.001) continue;
    const travel = travelMinutes(r, user);
    const nameMatches = query && r.name.toLowerCase().includes(query);

    const matches = (byRestaurant.get(r.id) || []).filter((d) =>
      !blockReason(d, rules) &&
      (!query || nameMatches || d.name.toLowerCase().includes(query)) &&
      (!filters.veg_only || d.veg_type === 'veg') &&
      (!filters.max_price || d.price <= filters.max_price) &&
      (!filters.min_spice || d.spice_level >= filters.min_spice) &&
      (!filters.max_eta_minutes || d.prep_minutes + travel <= filters.max_eta_minutes));
    if (!matches.length) continue;

    matches.sort((a, b) => b.rating - a.rating || a.price - b.price);
    results.push({
      ...publicRestaurant(r, user),
      eta_minutes: Math.min(...matches.map((d) => d.prep_minutes)) + travel,
      matching_dishes: matches.slice(0, 4).map((d) => ({ ...publicDish(d), eta_minutes: d.prep_minutes + travel })),
    });
  }
  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return { city, restaurants: results.slice(0, filters.limit || 5), total_found: results.length };
}

export async function getMenu(db, user, restaurantId, limits = {}) {
  const [r] = await db.query('SELECT * FROM restaurants WHERE id = $1', [restaurantId]);
  if (!r) fail('NOT_FOUND', `No restaurant ${restaurantId}`);
  const rules = effectiveRules(user, limits);
  const dishes = await db.query('SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id', [restaurantId]);
  return {
    restaurant: publicRestaurant(r, user),
    dishes: dishes.filter((d) => !blockReason(d, rules)).map(publicDish),
    unavailable_for_you: dishes.filter((d) => blockReason(d, rules))
      .map((d) => ({ name: d.name, reason: blockReason(d, rules) })),
  };
}

const cartRows = (db, userId) => db.query(
  `SELECT d.*, c.quantity FROM cart_items c JOIN dishes d ON d.id = c.dish_id
   WHERE c.user_id = $1 ORDER BY d.id`, [userId]);

async function summarise(db, user, rows) {
  if (!rows.length) return { restaurant_id: null, restaurant_name: null, items: [], total: 0, eta_minutes: null };
  const [r] = await db.query('SELECT * FROM restaurants WHERE id = $1', [rows[0].restaurant_id]);
  return {
    restaurant_id: r.id,
    restaurant_name: r.name,
    items: rows.map((d) => ({
      dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price, line_total: d.price * d.quantity,
    })),
    total: rows.reduce((sum, d) => sum + d.price * d.quantity, 0),
    eta_minutes: Math.max(...rows.map((d) => d.prep_minutes)) + travelMinutes(r, user),
  };
}

export async function viewCart(db, user) {
  return summarise(db, user, await cartRows(db, user.id));
}

// quantity is added to the cart (mode "add") or replaces the current amount (mode "set"; 0 removes).
export async function addToCart(db, user, { dish_id, quantity = 1, mode = 'add', replace_cart = false, ...limits }) {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) fail('BAD_QUANTITY', 'Quantity must be 0 to 50');
  if (mode === 'add' && quantity === 0) fail('BAD_QUANTITY', 'Use mode "set" with quantity 0 to remove a dish');

  return db.tx(async (t) => {
    await t.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]); // one cart change at a time
    if (quantity === 0) {
      await t.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [user.id, dish_id]);
      return summarise(t, user, await cartRows(t, user.id));
    }
    const [dish] = await t.query('SELECT * FROM dishes WHERE id = $1', [dish_id]);
    if (!dish) fail('NOT_FOUND', `No dish ${dish_id}`);
    const reason = blockReason(dish, effectiveRules(user, limits));
    if (reason) fail('BLOCKED', `Cannot add ${dish.name}: ${reason}`);
    const [r] = await t.query('SELECT * FROM restaurants WHERE id = $1', [dish.restaurant_id]);
    if (!isOpen(r)) fail('RESTAURANT_CLOSED', `${r.name} is closed and cannot take orders`);
    if (r.city !== user.city) fail('OUT_OF_AREA', `${r.name} is in ${r.city}; you are in ${user.city}`);

    const current = await cartRows(t, user.id);
    if (current.length && current[0].restaurant_id !== dish.restaurant_id) {
      if (!replace_cart) fail('OTHER_RESTAURANT', 'Cart has items from another restaurant. Ask the user, then retry with replace_cart=true');
      await t.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    }
    const had = current.find((d) => d.id === dish_id)?.quantity || 0;
    const next = mode === 'set' ? quantity : had + quantity;
    if (next > 50) fail('BAD_QUANTITY', 'At most 50 of one dish');
    await t.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`, [user.id, dish_id, next]);
    return summarise(t, user, await cartRows(t, user.id));
  });
}

const hashCart = (user, rows) => createHash('sha256')
  .update(JSON.stringify([user.address, ...rows.map((d) => [d.id, d.quantity, d.price])]))
  .digest('hex');

// Re-checks every rule against the cart as it is now. Used by both preview and place.
async function checkCart(db, user, limits) {
  const rows = await cartRows(db, user.id);
  if (!rows.length) fail('EMPTY_CART', 'The cart is empty');
  const rules = effectiveRules(user, limits);
  for (const d of rows) {
    const reason = blockReason(d, rules);
    if (reason) fail('BLOCKED', `Cannot order ${d.name}: ${reason}. Remove it from the cart`);
  }
  const summary = await summarise(db, user, rows);
  const [r] = await db.query('SELECT * FROM restaurants WHERE id = $1', [summary.restaurant_id]);
  if (!isOpen(r)) fail('RESTAURANT_CLOSED', `${r.name} is closed and cannot take orders`);
  if (limits.max_total && summary.total > limits.max_total) {
    fail('OVER_LIMIT', `Cart total ₹${summary.total} is above the limit of ₹${limits.max_total}`);
  }
  return { rows, summary };
}

export async function previewOrder(db, user, limits = {}) {
  const { rows, summary } = await checkCart(db, user, limits);
  const id = `conf_${randomBytes(16).toString('hex')}`;
  const expiresAt = new Date(Date.now() + config.confirmTtlSeconds * 1000);
  await db.query(
    'INSERT INTO confirmations (id, user_id, cart_hash, total, limits, expires_at) VALUES ($1,$2,$3,$4,$5,$6)',
    [id, user.id, hashCart(user, rows), summary.total, JSON.stringify(limits), expiresAt]);

  const warnings = [];
  const highValue = summary.total > config.highValueLimit;
  if (highValue) warnings.push(`Total is above ₹${config.highValueLimit}. Ask the user a second time, then call place_order with confirm_high_value=true`);
  if (summary.total > user.budget) warnings.push(`Total is above your usual budget of ₹${user.budget}`);
  return {
    confirmation_id: id, expires_at: expiresAt.toISOString(), ...summary,
    delivery_address: user.address, requires_high_value_confirmation: highValue, warnings,
  };
}

export async function placeOrder(db, user, { confirmation_id, confirm_high_value = false }) {
  return db.tx(async (t) => {
    await t.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const [c] = await t.query('SELECT * FROM confirmations WHERE id = $1 AND user_id = $2', [confirmation_id || '', user.id]);
    if (!c) fail('BAD_CONFIRMATION', 'Unknown confirmation id. Call preview_order first');
    if (c.used_at) fail('BAD_CONFIRMATION', 'This confirmation id was already used');
    if (new Date(c.expires_at) < new Date()) fail('BAD_CONFIRMATION', 'Confirmation expired. Call preview_order again');
    const { rows, summary } = await checkCart(t, user, c.limits);
    if (hashCart(user, rows) !== c.cart_hash) fail('BAD_CONFIRMATION', 'The cart changed after the preview. Call preview_order again');
    if (summary.total > config.highValueLimit && !confirm_high_value) {
      fail('HIGH_VALUE', `Order is ₹${summary.total}, above ₹${config.highValueLimit}. Ask the user again, then pass confirm_high_value=true`);
    }
    await t.query('UPDATE confirmations SET used_at = now() WHERE id = $1', [c.id]);
    const [order] = await t.query(
      `INSERT INTO orders (user_id, restaurant_id, items, total, address, eta_minutes, status, next_step_at)
       VALUES ($1,$2,$3,$4,$5,$6,'PLACED',$7) RETURNING *`,
      [user.id, summary.restaurant_id, JSON.stringify(summary.items), summary.total, user.address,
        summary.eta_minutes, new Date(Date.now() + config.simStepSeconds * 1000)]);
    await t.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return publicOrder({ ...order, restaurant_name: summary.restaurant_name });
  });
}

export const publicOrder = (o) => ({
  order_id: o.id, status: o.status, restaurant_name: o.restaurant_name, items: o.items,
  total: o.total, eta_minutes: o.eta_minutes, placed_at: new Date(o.created_at).toISOString(),
});

const ORDER_SELECT = 'SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id';

export async function listOrders(db, user, limit = 10) {
  const rows = await db.query(`${ORDER_SELECT} WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT $2`, [user.id, limit]);
  return rows.map(publicOrder);
}

export async function trackOrder(db, user, orderId) {
  const [o] = orderId
    ? await db.query(`${ORDER_SELECT} WHERE o.id = $1 AND o.user_id = $2`, [orderId, user.id])
    : await db.query(`${ORDER_SELECT} WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 1`, [user.id]);
  if (!o) fail('NOT_FOUND', 'No such order');
  return publicOrder(o);
}

export async function cancelOrder(db, user, orderId) {
  const [done] = await db.query(
    `UPDATE orders SET status = 'CANCELLED', next_step_at = NULL
     WHERE id = $1 AND user_id = $2 AND status IN ('PLACED','ACCEPTED') RETURNING id`, [orderId, user.id]);
  const order = await trackOrder(db, user, orderId);
  if (!done) fail('CANNOT_CANCEL', `Order is ${order.status}; it can only be cancelled while PLACED or ACCEPTED`);
  return order;
}
