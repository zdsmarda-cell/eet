import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

function resolveJwtSigningKey(): Buffer {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
    return Buffer.from(process.env.JWT_SECRET.trim(), 'utf8');
  }
  const secretPath = path.resolve(process.cwd(), 'server/data/.jwt-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const hex = fs.readFileSync(secretPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const generated = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, generated.toString('hex'), { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32);
  }
}

const JWT_SIGNING_KEY: Buffer = resolveJwtSigningKey();

export const CERT_ENCRYPTION_KEY: Buffer = crypto
  .createHash('sha256')
  .update(JWT_SIGNING_KEY)
  .update('cert-envelope-v1')
  .digest();

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // max 1 hour
export const REFRESH_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours sliding inactivity session

export type UserRole = 'admin' | 'user';

export interface JwtPayload {
  sub: string; // customerId
  email: string;
  role?: UserRole;
  type: 'access' | 'refresh';
  jti: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  customerId?: string;
  customerEmail?: string;
  customerRole?: UserRole;
  tokenExp?: number;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function signJwt(params: {
  sub: string;
  email: string;
  role?: UserRole;
  type: 'access' | 'refresh';
  ttlSeconds: number;
}): { token: string; payload: JwtPayload } {
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtPayload = {
    sub: params.sub,
    email: params.email,
    role: params.role ?? 'user',
    type: params.type,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + params.ttlSeconds,
  };

  const headerEncoded = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadEncoded = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerEncoded}.${payloadEncoded}`;

  const signature = crypto
    .createHmac('sha256', JWT_SIGNING_KEY)
    .update(signingInput)
    .digest();

  return {
    token: `${signingInput}.${base64UrlEncode(signature)}`,
    payload,
  };
}

export function verifyJwt(token: string, expectedType: 'access' | 'refresh'): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== 'HS256') return null;

    const expectedSig = crypto
      .createHmac('sha256', JWT_SIGNING_KEY)
      .update(`${headerB64}.${payloadB64}`)
      .digest();
    const providedSig = base64UrlDecode(sigB64);

    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as JwtPayload;
    if (payload.type !== expectedType) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (!payload.sub || !payload.jti) return null;
    return payload;
  } catch {
    return null;
  }
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Chybí přístupový JWT token. Přihlaste se prosím.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  const payload = verifyJwt(token, 'access');
  if (!payload) {
    res.status(401).json({
      error: 'Přístupový JWT token je neplatný nebo vypršel (1 h). Obnovte relaci.',
      code: 'TOKEN_EXPIRED',
    });
    return;
  }

  req.customerId = payload.sub;
  req.customerEmail = payload.email;
  req.customerRole = payload.role === 'admin' ? 'admin' : 'user';
  req.tokenExp = payload.exp;
  next();
}
