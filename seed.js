import { readFileSync } from 'node:fs';
import { createUser } from './auth.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url)));

// Bulk insert: one statement per 500 rows, so seeding a remote database takes seconds.
async function insert(db, table, columns, rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const params = [];
    const values = rows.slice(i, i + 500).map((row) =>
      `(${columns.map((c) => `$${params.push(row[c])}`).join(',')})`);
    await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${values.join(',')} ON CONFLICT (id) DO NOTHING`, params);
  }
}

export async function seed(db) {
  const [{ count }] = await db.query('SELECT count(*)::int AS count FROM dishes');
  if (count >= 3000) return;
  await insert(db, 'restaurants',
    ['id', 'name', 'city', 'cuisine', 'description', 'lat', 'lng', 'rating', 'open_hours', 'is_open', 'price_band'],
    load('restaurants'));
  await insert(db, 'dishes',
    ['id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level', 'allergens', 'price', 'prep_minutes', 'rating'],
    load('dishes'));
}

// A public demo login for reviewers (listed in the README).
export async function seedDemoUser(db) {
  await createUser(db,
    { name: 'Demo', address: '12 Anna Salai, Chennai', city: 'Chennai', diet: 'veg', allergens: ['peanut'], budget: 500 },
    { email: 'demo@twiggy.test', password: 'TwiggyDemo123' });
}
