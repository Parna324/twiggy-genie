import express from 'express';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import * as auth from './auth.js';
import * as shop from './commerce.js';
import { chatHistory, clearChat, runTurn } from './agent.js';
import { AppError } from './errors.js';
import { handleMcp } from './mcp.js';
import { orderEvents } from './simulator.js';

const COOKIE = 'twiggy_token';
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 60 * 86_400_000 };
const readCookie = (req) => req.headers.cookie?.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1];
const bearer = (req) => req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];

// Simple per-minute limit. It is kept in memory, which is enough for one server.
function limit(perMinute, keyOf) {
  const hits = new Map();
  setInterval(() => hits.clear(), 60_000).unref();
  return (req, res, next) => {
    const key = keyOf(req);
    hits.set(key, (hits.get(key) ?? 0) + 1);
    if (hits.get(key) > perMinute) throw new AppError('SLOW_DOWN', 'Too many requests. Wait a minute and try again.', 429);
    next();
  };
}
const byIp = (req) => req.ip;

async function requireUser(req, res, next) {
  req.token = bearer(req) ?? readCookie(req);
  req.user = await auth.userForToken(req.token);
  if (!req.user) throw new AppError('LOGIN_REQUIRED', 'Please log in.', 401);
  next();
}

function openStream(res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' }).flushHeaders();
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  res.on('close', () => clearInterval(ping));
  return (type, data) => res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
}

export function createApp({ mcpUrl, model }) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (req, res) => res.json({ ok: true }));
  app.all('/mcp', limit(600, (req) => bearer(req) ?? req.ip), handleMcp);

  app.post('/api/eval/token', limit(120, byIp), async (req, res) => {
    res.json({ token: await auth.createEvalUser(auth.evalProfile.parse(req.body)) });
  });

  app.post('/api/signup', limit(20, byIp), async (req, res) => {
    res.cookie(COOKIE, await auth.signUp(auth.signupInput.parse(req.body)), cookieOptions).json({ ok: true });
  });
  app.post('/api/login', limit(20, byIp), async (req, res) => {
    res.cookie(COOKIE, await auth.logIn(req.body?.email, req.body?.password), cookieOptions).json({ ok: true });
  });
  app.post('/api/logout', requireUser, async (req, res) => {
    await auth.revokeToken(req.token);
    res.clearCookie(COOKIE).json({ ok: true });
  });

  app.get('/api/me', requireUser, (req, res) => {
    const { name, email, diet, allergens, budget, city, address } = req.user;
    res.json({ name, email, diet, allergens, budget, city, address });
  });
  app.put('/api/me', requireUser, async (req, res) => {
    await auth.updateProfile(req.user.id, auth.profileUpdate.parse(req.body));
    res.json({ ok: true });
  });
  app.post('/api/mcp-token', requireUser, async (req, res) => res.json({ token: await auth.issueToken(req.user.id) }));

  // Commerce API
  const filters = z.object({
    query: z.string().max(100), cuisine: z.string().max(40), veg_only: z.stringbool(), max_price: z.coerce.number().int(), min_rating: z.coerce.number(),
    max_eta_minutes: z.coerce.number().int(), min_spice: z.coerce.number().int(), max_spice: z.coerce.number().int(), include_closed: z.stringbool(), limit: z.coerce.number().int().min(1).max(20),
  }).partial();
  const cartInput = z.object({
    dish_id: z.string(), quantity: z.number().int().min(0).max(20).optional(), mode: z.enum(['add', 'set']).optional(), replace_cart: z.boolean().optional(),
  });
  app.get('/api/restaurants', requireUser, async (req, res) => res.json(await shop.searchRestaurants(req.user, filters.parse(req.query))));
  app.get('/api/restaurants/:id/menu', requireUser, async (req, res) => res.json(await shop.getMenu(req.user, req.params.id)));
  app.get('/api/cart', requireUser, async (req, res) => res.json(await shop.viewCart(req.user)));
  app.post('/api/cart', requireUser, async (req, res) => res.json(await shop.addToCart(req.user, cartInput.parse(req.body))));
  app.post('/api/orders/preview', requireUser, async (req, res) => res.json(await shop.previewOrder(req.user)));
  app.post('/api/orders', requireUser, async (req, res) => res.json(await shop.placeOrder(req.user, req.body?.confirmation_id)));
  app.get('/api/orders/latest', requireUser, async (req, res) => res.json(await shop.trackOrder(req.user)));
  app.get('/api/orders/:id', requireUser, async (req, res) => res.json(await shop.trackOrder(req.user, req.params.id)));
  app.post('/api/orders/:id/cancel', requireUser, async (req, res) => res.json(await shop.cancelOrder(req.user, req.params.id)));

  // Genie chat
  const busy = new Set();
  app.get('/api/chat', requireUser, async (req, res) => res.json(await chatHistory(req.user.id)));
  app.delete('/api/chat', requireUser, async (req, res) => {
    if (busy.has(req.user.id)) throw new AppError('BUSY', 'Genie is still answering.', 409);
    await clearChat(req.user.id);
    res.json({ ok: true });
  });
  app.post('/api/chat', requireUser, limit(15, (req) => req.user.id), async (req, res) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(500) }).parse(req.body);
    if (busy.has(req.user.id)) throw new AppError('BUSY', 'Genie is still answering.', 409);
    busy.add(req.user.id);
    const emit = openStream(res);
    try {
      const { stats } = await runTurn({ user: req.user, token: req.token, mcpUrl: mcpUrl(), text: message, emit, model });
      emit('done', { stats: { failed: stats.failed, models: stats.models, input_tokens: stats.input, output_tokens: stats.output } });
    } catch (err) {
      console.error(err);
      emit('error', { message: 'Something went wrong. Please try again.' });
    } finally {
      busy.delete(req.user.id);
      res.end();
    }
  });
  app.get('/api/events', requireUser, (req, res) => {
    const emit = openStream(res);
    const onOrder = (update) => emit('order', update);
    orderEvents.on(req.user.id, onOrder);
    res.on('close', () => orderEvents.off(req.user.id, onOrder));
  });

  app.use('/api', () => { throw new AppError('NOT_FOUND', 'No such endpoint.', 404); });
  app.use(express.static(fileURLToPath(new URL('../web/dist', import.meta.url))));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: 'BAD_INPUT', message: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') });
    }
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code, message: err.message });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'BAD_REQUEST', message: 'The request could not be read.' });
    console.error(err);
    res.status(500).json({ error: 'SERVER_ERROR', message: 'Something went wrong. Please try again.' });
  });
  return app;
}
