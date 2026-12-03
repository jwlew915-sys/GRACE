// GET /api/media-photo?p=media/<event>/<file>.jpg — streams one web-size photo from the
// PRIVATE Blob store, only to visitors past the gate. There is no public URL for any photo.
import { get } from '@vercel/blob';
import { hasAccess } from './_lib/gate.js';

const SAFE_PATH = /^media\/[a-z0-9-]+\/[a-z0-9-]+\.(jpg|webp)$/;

export default {
  async fetch(request) {
    let allowed;
    try {
      allowed = hasAccess(request);
    } catch {
      return new Response('Media is not configured yet', { status: 500 });
    }
    if (!allowed) {
      return new Response('Sign-in required', { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }

    const pathname = new URL(request.url).searchParams.get('p') || '';
    if (!SAFE_PATH.test(pathname)) return new Response('Bad request', { status: 400 });

    let result;
    try {
      result = await get(pathname, {
        access: 'private',
        ifNoneMatch: request.headers.get('if-none-match') ?? undefined,
      });
    } catch (err) {
      console.error('media-photo:', err?.message);
      return new Response('Unavailable', { status: 503 });
    }
    if (!result) return new Response('Not found', { status: 404 });

    const headers = {
      ETag: result.blob.etag,
      'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': 'inline',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    };
    if (result.statusCode === 304) return new Response(null, { status: 304, headers });
    return new Response(result.stream, {
      headers: { ...headers, 'Content-Type': result.blob.contentType },
    });
  },
};
