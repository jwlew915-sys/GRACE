// Shared helpers for the media email gate.
// The gate is a soft barrier by design (owner decision, Dec 2026): any email gets in
// immediately; the signed cookie just remembers that this device has given one.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'grace_media';
export const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function secret() {
  const s = process.env.MEDIA_COOKIE_SECRET;
  if (!s || s.length < 32) {
    throw new Error('MEDIA_COOKIE_SECRET is missing or shorter than 32 characters');
  }
  return s;
}

const sign = (payload) => createHmac('sha256', secret()).update(payload).digest();

export function issueToken(now = Date.now()) {
  const payload = Buffer.from(
    JSON.stringify({ v: 1, exp: Math.floor(now / 1000) + MAX_AGE }),
  ).toString('base64url');
  return `${payload}.${sign(payload).toString('base64url')}`;
}

export function readCookie(request, name = COOKIE) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

// Throws if the server is not configured (missing secret) so callers can answer 500.
export function hasAccess(request) {
  const token = readCookie(request);
  if (!token) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = sign(payload);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof exp === 'number' && exp * 1000 > Date.now();
  } catch {
    return false;
  }
}

export const accessCookie = (token) =>
  `${COOKIE}=${token}; Max-Age=${MAX_AGE}; Path=/; HttpOnly; Secure; SameSite=Lax`;

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      ...headers,
    },
  });
