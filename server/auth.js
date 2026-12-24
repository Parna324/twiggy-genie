import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { db } from './db.js';
import { AppError } from './errors.js';
import { DIETS, normaliseAllergen } from './rules.js';

const scryptAsync = promisify(scrypt);
const TOKEN_DAYS = 60;
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const actual = Buffer.from(await hashPassword(password, stored.split(':')[0]));
  return timingSafeEqual(actual, Buffer.from(stored));
}

const profileFields = {
  diet: z.enum(DIETS),
  allergens: z.array(z.string().trim().min(1).max(30)).max(20).default([]).transform((list) => [...new Set(list.map(normaliseAllergen))]),
  budget: z.number().int().min(1).max(100_000).default(500),
  city: z.string().trim().min(1).max(60),
};
export const evalProfile = z.object(profileFields);
export const profileUpdate = z.object({ ...profileFields, address: z.string().trim().min(5).max(200) });
export const signupInput = profileUpdate.extend({
  name: z.string().trim().min(1).max(60),
  email: z.email().max(200).transform((s) => s.toLowerCase()),
  password: z.string().min(8).max(200),
});

// The address is free text, so distance is measured from the city centre: the
// average position of that city's restaurants.
async function cityCentre(city) {
  const [row] = await db('SELECT min(city) AS city, avg(lat) AS lat, avg(lng) AS lng FROM restaurants WHERE lower(city) = lower($1)', [city]);
  if (!row?.city) {
    const cities = await db('SELECT DISTINCT city FROM restaurants ORDER BY city');
    throw new AppError('UNKNOWN_CITY', `We deliver in ${cities.map((c) => c.city).join(', ')}.`);
  }
  return row;
}

export async function issueToken(userId) {
  const token = `twg_${randomBytes(32).toString('base64url')}`;
  await db(`INSERT INTO tokens VALUES ($1, $2, now() + interval '${TOKEN_DAYS} days')`, [hashToken(token), userId]);
  return token;
}

export const revokeToken = (token) => db('DELETE FROM tokens WHERE token_hash = $1', [hashToken(token)]);

export async function userForToken(token) {
  if (!token) return null;
  const [user] = await db(
    `SELECT u.id, u.name, u.email, u.diet, u.allergens, u.budget, u.city, u.address, u.lat, u.lng
     FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [hashToken(token)],
  );
  return user ?? null;
}

async function insertUser(p, passwordHash) {
  const centre = await cityCentre(p.city);
  const [user] = await db(
    `INSERT INTO users (email, name, password_hash, diet, allergens, budget, city, address, lat, lng)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [p.email, p.name, passwordHash, p.diet, p.allergens, p.budget, centre.city, p.address, centre.lat, centre.lng],
  );
  if (!user) throw new AppError('EMAIL_TAKEN', 'That email already has an account. Log in instead.', 409);
  return user.id;
}

export async function signUp(input) {
  return issueToken(await insertUser(input, await hashPassword(input.password)));
}

export async function createEvalUser(profile) {
  const id = await insertUser({ ...profile, email: `eval-${randomUUID()}@example.test`, name: 'Eval user', address: `City centre, ${profile.city}` }, null);
  return issueToken(id);
}

export async function logIn(email, password) {
  const [user] = await db('SELECT id, password_hash FROM users WHERE email = $1', [String(email).trim().toLowerCase()]);
  // Hash even when the account does not exist, so timing does not reveal which emails are registered.
  const ok = await passwordMatches(String(password), user?.password_hash ?? `none:${'0'.repeat(128)}`);
  if (!user?.password_hash || !ok) throw new AppError('BAD_LOGIN', 'Wrong email or password.', 401);
  return issueToken(user.id);
}

export async function updateProfile(userId, p) {
  const centre = await cityCentre(p.city);
  await db('UPDATE users SET diet = $2, allergens = $3, budget = $4, city = $5, address = $6, lat = $7, lng = $8 WHERE id = $1',
    [userId, p.diet, p.allergens, p.budget, centre.city, p.address, centre.lat, centre.lng]);
}
