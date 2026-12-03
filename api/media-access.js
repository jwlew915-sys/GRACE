// POST /api/media-access  { email, news, company }
// Lets the visitor in right away (owner decision), records the email in GRACE's Google Sheet
// in the background, and sets a signed 30-day cookie.
import { waitUntil } from '@vercel/functions';
import { put } from '@vercel/blob';
import { issueToken, accessCookie, json } from './_lib/gate.js';

const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,253}\.[A-Za-z]{2,}$/;

export default {
  async fetch(request) {
    if (request.method !== 'POST') return json({ error: 'method' }, 405, { Allow: 'POST' });

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'body' }, 400);
    }

    // Honeypot: real people never fill the hidden "company" field. Answer like a success
    // but set no cookie and record nothing.
    if (typeof body?.company === 'string' && body.company.trim() !== '') {
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }

    const email = String(body?.email ?? '').trim().toLowerCase();
    if (email.length > 254 || !EMAIL.test(email)) return json({ error: 'email' }, 400);

    let token;
    try {
      token = issueToken();
    } catch (err) {
      console.error('media-access:', err.message);
      return json({ error: 'config' }, 500);
    }

    const row = {
      email,
      news: body?.news === true,
      page: (request.headers.get('referer') || '').slice(0, 300),
      at: new Date().toISOString(),
    };
    // Sheet first; if it isn't set up yet or fails, keep the row in the private Blob store
    // (signins/) so no sign-up is lost. Export with `npm run media:signins`.
    waitUntil(recordEmail(row).then((ok) => (ok ? null : backupEmail(row))));

    return new Response(null, {
      status: 204,
      headers: { 'Set-Cookie': accessCookie(token), 'Cache-Control': 'no-store' },
    });
  },
};

async function recordEmail(row) {
  const url = process.env.SHEET_WEBHOOK_URL;
  const secret = process.env.SHEET_WEBHOOK_SECRET;
  if (!url || !secret) {
    console.warn('media-access: SHEET_WEBHOOK_URL / SHEET_WEBHOOK_SECRET not set — backing up to Blob');
    return false;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, ...row }),
      signal: AbortSignal.timeout(10_000),
    });
    const out = await res.json().catch(() => null);
    if (!res.ok || out?.ok !== true) {
      console.error('media-access: sheet webhook rejected the row', res.status, out?.error ?? '');
      return false;
    }
    return true;
  } catch (err) {
    console.error('media-access: sheet webhook failed', err?.message);
    return false;
  }
}

async function backupEmail(row) {
  try {
    const id = `${row.at.replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
    await put(`signins/${row.at.slice(0, 10)}/${id}.json`, JSON.stringify(row), {
      access: 'private',
      addRandomSuffix: false,
      contentType: 'application/json',
    });
  } catch (err) {
    console.error('media-access: Blob backup failed — email lost', err?.message);
  }
}
