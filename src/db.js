// One tiny interface over two Postgres engines:
//  - DATABASE_URL set   -> a real Postgres server (Neon, Supabase)
//  - DATABASE_URL empty -> PGlite, Postgres running inside this process (dev and tests)
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  budget INTEGER NOT NULL DEFAULT 500
);
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
  description TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  rating REAL NOT NULL, open_hours TEXT NOT NULL, is_open BOOLEAN NOT NULL, price_band INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL, jain_friendly BOOLEAN NOT NULL, spice_level INTEGER NOT NULL,
  allergens TEXT[] NOT NULL, price INTEGER NOT NULL, prep_minutes INTEGER NOT NULL, rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  limits JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  items JSONB NOT NULL,
  total INTEGER NOT NULL,
  address TEXT NOT NULL,
  eta_minutes INTEGER NOT NULL,
  status TEXT NOT NULL,
  next_step_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS chat_sessions (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state JSONB NOT NULL
);
`;

// Accepts common paste mistakes: a leading "psql", quotes, or "DATABASE_URL=".
export const cleanDatabaseUrl = (value) => value.match(/postgres(?:ql)?:\/\/[^\s'"]+/)?.[0] || '';

// Opens the configured database. If it cannot be reached, the app still starts on a temporary
// embedded database, so the site stays up. /health reports which one is in use.
export async function openDb({ databaseUrl, pgliteDir }) {
  if (databaseUrl) {
    const url = cleanDatabaseUrl(databaseUrl);
    try {
      if (!url) throw new Error('it does not contain a postgresql:// address');
      return { db: await createDb({ databaseUrl: url }), kind: 'postgres' };
    } catch (err) {
      // The embedded database needs far more memory than a free 512 MB server has,
      // so in production stop here with a clear reason.
      if (process.env.NODE_ENV === 'production') {
        throw new Error(`DATABASE_URL could not be used: ${err.code || err.message}. Set it to the full postgresql:// connection string.`);
      }
      console.error(`WARNING: DATABASE_URL could not be used (${err.code || err.message}). Using a TEMPORARY database: accounts and orders are lost on restart.`);
      return { db: await createDb({ databaseUrl: '', pgliteDir: '' }), kind: 'temporary' };
    }
  }
  return { db: await createDb({ databaseUrl: '', pgliteDir }), kind: 'embedded' };
}

export async function createDb({ databaseUrl, pgliteDir }) {
  let db;
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 15_000 });
    pool.on('error', (err) => console.error('postgres pool error', err.message));
    db = {
      query: async (text, params) => (await pool.query(text, params)).rows,
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn({ query: async (t, p) => (await client.query(t, p)).rows });
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
      exec: (sql) => pool.query(sql),
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(pgliteDir || undefined); // no directory = in memory
    db = {
      query: async (text, params) => (await lite.query(text, params)).rows,
      tx: (fn) => lite.transaction((t) => fn({ query: async (q, p) => (await t.query(q, p)).rows })),
      exec: (sql) => lite.exec(sql),
      close: () => lite.close(),
    };
  }
  try {
    await db.exec(SCHEMA);
  } catch (err) {
    await db.close();
    throw err;
  }
  return db;
}
