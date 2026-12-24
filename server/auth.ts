import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

export interface User { id: string; email: string; name: string; role: 'fan' | 'admin' }
declare global { namespace Express { interface Request { user?: User } } }

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** scrypt is deliberately slow and memory-hard; a random salt per user defeats precomputed tables. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':') as [string, string];
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}
// Checked when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

const tokenFor = (u: User) => jwt.sign({ sub: u.id }, config.jwtSecret, { expiresIn: '7d', algorithm: 'HS256' });
const publicUser = (r: Record<string, any>): User => ({ id: r.id, email: r.email, name: r.name, role: r.role });

export function createAuth(db: Db) {
  async function userFrom(req: Request): Promise<User | undefined> {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return undefined;
    let id: string;
    try {
      id = (jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as { sub: string }).sub;
    } catch {
      throw new HttpError(401, 'invalid_token', 'Your session has expired. Log in again.');
    }
    // The role comes from the database on every request, never from the token or the client.
    const [row] = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!row) throw new HttpError(401, 'invalid_token', 'This account no longer exists.');
    return publicUser(row);
  }

  return {
    async signup(body: any) {
      const email = String(body?.email ?? '').trim().toLowerCase();
      const name = String(body?.name ?? '').trim();
      const password = body?.password;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
      if (typeof password !== 'string' || password.length < 6 || password.length > 128) throw new HttpError(400, 'invalid_password', 'Use a password of 6 to 128 characters.');
      if (!name || name.length > 40) throw new HttpError(400, 'invalid_name', 'Enter a name of up to 40 characters.');
      // Any "role" in the body is ignored: everyone who signs up is a fan.
      const [row] = await db.query(
        `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING RETURNING *`,
        [randomUUID(), email, name, await hashPassword(password)]);
      if (!row) throw new HttpError(409, 'email_taken', 'An account with this email already exists. Log in instead.');
      const user = publicUser(row);
      return { token: tokenFor(user), user };
    },

    async login(body: any) {
      const email = String(body?.email ?? '').trim().toLowerCase();
      const [row] = await db.query('SELECT * FROM users WHERE email = $1', [email]);
      const ok = await verifyPassword(String(body?.password ?? '').slice(0, 128), row?.password_hash ?? DUMMY_HASH);
      if (!row || !ok) throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect.');
      const user = publicUser(row);
      return { token: tokenFor(user), user };
    },

    optional: async (req: Request, _res: Response, next: NextFunction) => { req.user = await userFrom(req); next(); },
    required: async (req: Request, _res: Response, next: NextFunction) => {
      req.user = await userFrom(req);
      if (!req.user) throw new HttpError(401, 'login_required', 'Log in to do this.');
      next();
    },
    admin: async (req: Request, _res: Response, next: NextFunction) => {
      req.user = await userFrom(req);
      if (!req.user) throw new HttpError(401, 'login_required', 'Log in to do this.');
      if (req.user.role !== 'admin') throw new HttpError(403, 'admin_only', 'Only an admin can do this.');
      next();
    },

    /** Create the test logins listed in the environment, once. */
    async seed() {
      for (const u of config.seedUsers) {
        if (!u.email || !u.password) continue;
        await db.query(
          `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
          [randomUUID(), u.email.toLowerCase(), u.name, await hashPassword(u.password), u.role]);
      }
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
