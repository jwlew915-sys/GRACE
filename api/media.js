// GET /api/media — the event list for the media section, only for visitors past the gate.
// Source: media/manifest.json in GRACE's PRIVATE Vercel Blob store (written by scripts/media-sync.mjs).
import { get } from '@vercel/blob';
import { hasAccess, json } from './_lib/gate.js';

const MANIFEST = 'media/manifest.json';
let cache = { at: 0, data: null };

export default {
  async fetch(request) {
    if (request.method !== 'GET') return json({ error: 'method' }, 405, { Allow: 'GET' });

    let allowed;
    try {
      allowed = hasAccess(request);
    } catch (err) {
      console.error('media:', err.message);
      return json({ error: 'config' }, 500);
    }
    if (!allowed) return json({ error: 'gate' }, 401);

    try {
      return json(toClient(await loadManifest()));
    } catch (err) {
      console.error('media: manifest unavailable', err?.message);
      return json({ error: 'unavailable' }, 503);
    }
  },
};

async function loadManifest() {
  if (cache.data && Date.now() - cache.at < 60_000) return cache.data;
  const result = await get(MANIFEST, { access: 'private', useCache: false });
  if (!result || result.statusCode !== 200) throw new Error('manifest not found');
  const data = JSON.parse(await new Response(result.stream).text());
  cache = { at: Date.now(), data };
  return data;
}

const photoUrl = (pathname) => `/api/media-photo?p=${encodeURIComponent(pathname)}`;

function toClient(manifest) {
  const events = (manifest.events || [])
    .filter((e) => (e.videos?.length || 0) + (e.photos?.length || 0) > 0)
    .map((e) => ({
      slug: e.slug,
      title: e.title,
      date: e.date,
      dateLabel: e.dateLabel,
      place: e.place || null,
      videos: (e.videos || []).map((v) => ({
        id: v.id,
        title: v.title,
        duration: v.duration || null,
      })),
      photos: (e.photos || []).map((p) => ({
        thumb: photoUrl(p.thumb),
        full: photoUrl(p.full),
        w: p.w,
        h: p.h,
        alt: p.alt || '',
      })),
    }))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return { events };
}
