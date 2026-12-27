import express from 'express';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { config } from './config.js';
import * as auth from './auth.js';
import * as shop from './commerce.js';
import { mcpHandler } from './mcp.js';
import { orderEvents } from './simulator.js';
import { runGenie, resetChat } from './agent/genie.js';
import { callLlm } from './agent/llm.js';

const me = ({ id, email, name, address, city, diet, allergens, budget }) =>
  ({ id, email, name, address, city, diet, allergens, budget });

function openStream(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createApp(db, { llm = callLlm, selfUrl, databaseKind } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const user = auth.requireUser(db);
  const limit = (max) => rateLimit({ windowMs: 60_000, limit: max, standardHeaders: true, legacyHeaders: false });

  const startSession = async (res, u) => {
    res.cookie('session', await auth.issueToken(db, u.id), {
      httpOnly: true, sameSite: 'strict', secure: config.secureCookies, maxAge: 30 * 86400_000,
    });
    res.json({ user: me(u) });
  };

  app.get('/health', (req, res) => res.json({ ok: true, database: databaseKind }));

  // ---- Auth and profile (M1)
  app.post('/api/auth/signup', limit(10), async (req, res) => {
    const { email, password, ...profile } = auth.signupSchema.parse(req.body);
    const u = await auth.createUser(db, profile, { email, password });
    if (!u) return res.status(409).json({ error: 'That email is already registered' });
    await startSession(res, u);
  });
  app.post('/api/auth/login', limit(10), async (req, res) => {
    const u = await auth.login(db, req.body.email, req.body.password);
    if (!u) return res.status(401).json({ error: 'Wrong email or password' });
    await startSession(res, u);
  });
  app.post('/api/auth/logout', user, async (req, res) => {
    await auth.revokeToken(db, req.token);
    res.clearCookie('session').json({ ok: true });
  });
  app.get('/api/me', user, (req, res) => res.json({ user: me(req.user) }));
  app.put('/api/me', user, async (req, res) => {
    await auth.updateProfile(db, req.user.id, auth.profileSchema.parse(req.body));
    await resetChat(db, req.user.id);
    res.json({ ok: true });
  });
  app.post('/api/mcp-token', user, async (req, res) => res.json({ token: await auth.issueToken(db, req.user.id) }));

  // Required by the test contract: a fresh user with the given profile.
  app.post('/api/eval/token', limit(120), async (req, res) => {
    const u = await auth.createEvalUser(db, auth.evalProfileSchema.parse(req.body));
    res.json({ token: await auth.issueToken(db, u.id, 45) });
  });

  // ---- Commerce API (M2)
  const num = z.coerce.number().positive().optional();
  const bool = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
  const filters = z.object({
    query: z.string().optional(), cuisine: z.string().optional(), city: z.string().optional(), veg_only: bool,
    max_price: num, min_rating: num, max_eta_minutes: num, min_spice: num, limit: num,
  });
  app.get('/api/restaurants', user, async (req, res) =>
    res.json(await shop.searchRestaurants(db, req.user, filters.parse(req.query))));
  app.get('/api/restaurants/:id/menu', user, async (req, res) =>
    res.json(await shop.getMenu(db, req.user, req.params.id)));
  app.get('/api/cart', user, async (req, res) => res.json(await shop.viewCart(db, req.user)));
  app.post('/api/cart', user, async (req, res) => {
    const body = z.object({
      dish_id: z.string(), quantity: z.number().int().default(1),
      mode: z.enum(['add', 'set']).default('add'), replace_cart: z.boolean().default(false),
    }).parse(req.body);
    res.json(await shop.addToCart(db, req.user, body));
  });
  app.post('/api/orders/preview', user, async (req, res) => res.json(await shop.previewOrder(db, req.user)));
  app.post('/api/orders', user, async (req, res) => res.json(await shop.placeOrder(db, req.user, req.body)));
  app.get('/api/orders', user, async (req, res) => res.json(await shop.listOrders(db, req.user)));

  // ---- Live order updates (G3)
  app.get('/api/orders/stream', user, (req, res) => {
    const send = openStream(res);
    const onUpdate = (u) => u.userId === req.user.id && send('order', { order_id: u.order_id, status: u.status });
    orderEvents.on('update', onUpdate);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => { orderEvents.off('update', onUpdate); clearInterval(ping); });
  });
  app.get('/api/orders/:id', user, async (req, res) =>
    res.json(await shop.trackOrder(db, req.user, z.coerce.number().int().parse(req.params.id))));
  app.post('/api/orders/:id/cancel', user, async (req, res) =>
    res.json(await shop.cancelOrder(db, req.user, z.coerce.number().int().parse(req.params.id))));

  // ---- MCP server (M3): bearer token only, no cookies
  app.post('/mcp', auth.requireUser(db, { cookie: false }), mcpHandler(db));
  app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST' }));

  // ---- Genie chat (M4)
  const busy = new Set(); // one reply at a time per user, so two "yes" messages cannot race
  app.post('/api/chat', user, limit(60), async (req, res) => {
    const text = z.string().trim().min(1).max(1000).parse(req.body.message);
    if (busy.has(req.user.id)) return res.status(429).json({ error: 'Still working on your last message' });
    busy.add(req.user.id);
    const emit = openStream(res);
    try {
      await runGenie({
        db, llm, user: req.user, token: req.token, text, emit,
        mcpUrl: `${selfUrl || `http://127.0.0.1:${config.port}`}/mcp`,
      });
    } catch (err) {
      console.error('chat', err);
      emit('error', { message: 'Genie could not reply just now. Please try again.' });
    } finally {
      busy.delete(req.user.id);
      res.end();
    }
  });
  app.delete('/api/chat', user, async (req, res) => {
    await resetChat(db, req.user.id);
    res.json({ ok: true });
  });

  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  if (existsSync(dist)) app.use(express.static(dist));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    if (err instanceof shop.CommerceError) {
      return res.status(err.code === 'NOT_FOUND' ? 404 : 409).json({ error: err.message, code: err.code });
    }
    console.error(err);
    res.status(err.status || 500).json({ error: err.status ? 'Bad request' : 'Something went wrong' });
  });
  return app;
}
