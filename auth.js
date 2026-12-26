import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ALLERGENS, DIETS } from './guardrails.js';
import { CITY_CENTRES } from './geo.js';

const hash = (token) => createHash('sha256').update(token).digest('hex');
const city = z.string().transform((v, ctx) => {
  const found = Object.keys(CITY_CENTRES).find((c) => c.toLowerCase() === v.trim().toLowerCase());
  if (found) return found;
  ctx.addIssue({ code: 'custom', message: `city must be one of ${Object.keys(CITY_CENTRES).join(', ')}` });
  return z.NEVER;
});

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(60),
  address: z.string().trim().min(3).max(200),
  city,
  diet: z.enum(DIETS),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
  budget: z.number().int().positive().max(100000).default(500),
});
export const signupSchema = profileSchema.extend({
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(72),
});
export const evalProfileSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
  city,
  budget: z.number().positive().transform(Math.round).default(500),
});

export async function createUser(db, p, { email, password }) {
  const { lat, lng } = CITY_CENTRES[p.city]; // address is located at the city centre
  const passwordHash = password ? await bcrypt.hash(password, 10) : null;
  const [user] = await db.query(
    `INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (email) DO NOTHING RETURNING *`,
    [email, passwordHash, p.name, p.address, p.city, lat, lng, p.diet, p.allergens, p.budget]);
  return user;
}

export const createEvalUser = (db, p) => createUser(db,
  { ...p, name: 'Eval user', address: `1 Test Street, ${p.city}` },
  { email: `eval-${randomUUID()}@eval.invalid` });

export async function updateProfile(db, userId, p) {
  const { lat, lng } = CITY_CENTRES[p.city];
  await db.query(
    'UPDATE users SET name=$1, address=$2, city=$3, lat=$4, lng=$5, diet=$6, allergens=$7, budget=$8 WHERE id=$9',
    [p.name, p.address, p.city, lat, lng, p.diet, p.allergens, p.budget, userId]);
}

// Only a SHA-256 of each token is stored, so a leaked database does not leak logins.
export async function issueToken(db, userId, days = 30) {
  const token = `tw_${randomBytes(32).toString('hex')}`;
  await db.query('INSERT INTO tokens (token_hash, user_id, expires_at) VALUES ($1,$2,$3)',
    [hash(token), userId, new Date(Date.now() + days * 86400_000)]);
  return token;
}

export const revokeToken = (db, token) => db.query('DELETE FROM tokens WHERE token_hash = $1', [hash(token)]);

export async function login(db, email, password) {
  const [user] = await db.query('SELECT * FROM users WHERE email = $1', [String(email).toLowerCase()]);
  if (!user?.password_hash || !(await bcrypt.compare(String(password), user.password_hash))) return null;
  return user;
}

export async function userForToken(db, token) {
  if (!token) return null;
  const [user] = await db.query(
    'SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()',
    [hash(token)]);
  return user || null;
}

// Accepts "Authorization: Bearer <token>" (MCP clients, scripts) or the web session cookie.
export const requireUser = (db, { cookie = true } = {}) => async (req, res, next) => {
  const bearer = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  const token = bearer || (cookie ? req.cookies?.session : null);
  req.user = await userForToken(db, token);
  if (!req.user) return res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'Not signed in' });
  req.token = token;
  next();
};
