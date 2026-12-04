// POST /api/media-access  { email, news, company }
// Lets the visitor in right away (owner decision), records the sign-in in the background
// (Google Sheet webhook and/or an email via Resend — whichever is configured), and sets a
// signed 30-day cookie.
import { waitUntil } from '@vercel/functions';
import { put } from '@vercel/blob';
import { issueToken, accessCookie, json } from './_lib/gate.js';

const EMAIL = /^[^\s@<>()[\]\,;:"]{1,64}@[^\s@<>()[\]\,;:"]{1,253}\.[A-Za-z]{2,}$/;
// GRACE's public contact address (already listed on the site). Override with MEDIA_NOTIFY_TO.
const NOTIFY_TO = process.env.MEDIA_NOTIFY_TO || 'roslyngrace8@gmail.com';
// resend.dev works without verifying a domain, but only delivers to the Resend account's own
// address — so the Resend account must be created with NOTIFY_TO. Override with MEDIA_NOTIFY_FROM.
const NOTIFY_FROM = process.env.MEDIA_NOTIFY_FROM || 'GRACE website <onboarding@resend.dev>';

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
    // Sheet and/or email; if neither is set up or both fail, keep the row in the private Blob
    // store (signins/) so no sign-up is lost. Export with `npm run media:signins`.
    waitUntil(
      Promise.all([recordSheet(row), notifyEmail(row)]).then((oks) => (oks.some(Boolean) ? null : backupEmail(row))),
    );

    return new Response(null, {
      status: 204,
      headers: { 'Set-Cookie': accessCookie(token), 'Cache-Control': 'no-store' },
    });
  },
};

async function notifyEmail(row) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    return false;
  }
  const when = new Date(row.at).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const text = [
    'Someone signed in to the Media page on roslyngrace.org.',
    '',
    `Email: ${row.email}`,
    `Wants GRACE news: ${row.news ? 'Yes' : 'No'}`,
    `When: ${when} (New York time)`,
    `Came from: ${row.page || '(unknown)'}`,
  ].join('\n');
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: NOTIFY_FROM,
        to: [NOTIFY_TO],
        reply_to: row.email,
        subject: `Media sign-in: ${row.email}${row.news ? ' (wants GRACE news)' : ''}`,
        text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.error('media-access: Resend rejected the email', res.status, (await res.text()).slice(0, 300));
      return false;
    }
    return true;
  } catch (err) {
    console.error('media-access: Resend request failed', err?.message);
    return false;
  }
}

async function recordSheet(row) {
  const url = process.env.SHEET_WEBHOOK_URL?.trim();
  const secret = process.env.SHEET_WEBHOOK_SECRET?.trim();
  if (!url || !secret) return false;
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
  if (!process.env.SHEET_WEBHOOK_URL && !process.env.RESEND_API_KEY) {
    console.warn('media-access: no Sheet or email configured — backing up to Blob');
  }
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
