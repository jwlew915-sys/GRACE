#!/usr/bin/env node
// Publishes the GRACE media section from media-private/ to GRACE's PRIVATE Vercel Blob store.
//
//   npm run media:sync                 resize + upload new photos, publish the event list
//   npm run media:sync -- --dry-run    show what would happen; upload nothing
//   npm run media:sync -- --prune      also delete stored photos no longer in the list
//                                       (use when a photo must be taken down)
//
// Source of truth (local only, never committed — the GitHub repo is public):
//   media-private/manifest.json        events, YouTube links, titles, dates
//   media-private/photos/<slug>/       original photos for each event
// Needs BLOB_READ_WRITE_TOKEN in .env.local (Vercel → Storage → the private store → .env.local).
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { put, list, del } from '@vercel/blob';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'media-private');
const CACHE_FILE = path.join(SRC, '.sync-cache.json');
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run');
const PRUNE = args.has('--prune');
const PHOTO_EXT = /\.(jpe?g|png|webp|tiff?|heic|heif)$/i;
const FULL = 1600;
const THUMB = 640;

const warn = [];
const die = (msg) => { console.error(`\n✖ ${msg}\n`); process.exit(1); };

if (!DRY && !process.env.BLOB_READ_WRITE_TOKEN) {
  die('BLOB_READ_WRITE_TOKEN is not set. Put it in .env.local (Vercel → Storage → private store → .env.local tab), or run with --dry-run.');
}

const source = JSON.parse(await fs.readFile(path.join(SRC, 'manifest.json'), 'utf8').catch(() =>
  die('media-private/manifest.json not found.')));
const cache = existsSync(CACHE_FILE) ? JSON.parse(await fs.readFile(CACHE_FILE, 'utf8')) : {};

const youtubeId = (value) => {
  const s = String(value || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtu\.be\/|[?&]v=|\/(?:embed|live|shorts)\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
};
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'photo';
const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

async function upload(pathname, body, contentType, extra = {}) {
  if (DRY) return;
  await put(pathname, body, { access: 'private', contentType, addRandomSuffix: false, allowOverwrite: true, ...extra });
}

async function processPhoto(event, file, index, total) {
  const buf = await fs.readFile(file);
  const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
  const base = `${slugify(path.parse(file).name)}-${hash}`;
  const name = path.basename(file);
  const givenAlt = event.photoAlts?.[name];
  if (!givenAlt) warn.push(`${event.slug}/${name}: no alt text — add photoAlts["${name}"] (what is happening, who by role, where)`);
  const alt = givenAlt || `Photo ${index} of ${total} from ${event.title}`;
  const hit = cache[hash];
  if (hit && hit.slug === event.slug) return { thumb: hit.thumb, full: hit.full, w: hit.w, h: hit.h, alt, uploaded: false };

  let full, thumb;
  try {
    // rotate() applies the camera orientation; sharp drops EXIF (incl. GPS) unless asked to keep it.
    full = await sharp(buf).rotate().resize({ width: FULL, height: FULL, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    thumb = await sharp(buf).rotate().resize({ width: THUMB, height: THUMB, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 76, mozjpeg: true }).toBuffer();
  } catch (err) {
    warn.push(`${path.relative(ROOT, file)}: could not read (${err.message.split('\n')[0]}). HEIC photos must be saved as JPG first.`);
    return null;
  }
  const entry = {
    slug: event.slug,
    full: `media/${event.slug}/${base}-${FULL}.jpg`,
    thumb: `media/${event.slug}/${base}-${THUMB}.jpg`,
    w: full.info.width,
    h: full.info.height,
  };
  await upload(entry.full, full.data, 'image/jpeg');
  await upload(entry.thumb, thumb, 'image/jpeg');
  if (!DRY) cache[hash] = entry;
  return { thumb: entry.thumb, full: entry.full, w: entry.w, h: entry.h, alt, uploaded: true };
}

const published = [];
let newPhotos = 0;
for (const event of source.events || []) {
  const where = `event "${event.slug ?? '?'}"`;
  if (!/^[a-z0-9-]+$/.test(event.slug || '')) die(`${where}: slug must be lowercase letters, numbers and dashes.`);
  if (!event.title) die(`${where}: title is missing.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(event.date || '')) die(`${where}: date must be YYYY-MM-DD (used for ordering).`);
  if (!event.dateLabel) die(`${where}: dateLabel is missing (the date as visitors should see it).`);
  if (event.published === false) { warn.push(`${event.slug}: published is false — left out.`); continue; }

  const videos = [];
  for (const v of event.videos || []) {
    const id = youtubeId(v.youtube);
    if (!id) { warn.push(`${event.slug}: video "${v.title || '(untitled)'}" has no valid YouTube link yet — left out.`); continue; }
    if (v.captions !== 'reviewed') warn.push(`${event.slug}: video "${v.title || event.title}" — captions not reviewed. Check (or upload) its captions on YouTube, then add captions: "reviewed".`);
    videos.push({ id, title: v.title || event.title, duration: v.duration || null });
  }

  const folder = path.resolve(ROOT, event.photoFolder || path.join('media-private', 'photos', event.slug));
  const files = existsSync(folder)
    ? (await fs.readdir(folder)).filter((f) => PHOTO_EXT.test(f)).sort(naturalSort).map((f) => path.join(folder, f))
    : [];
  const photos = [];
  for (const [i, file] of files.entries()) {
    const p = await processPhoto(event, file, i + 1, files.length);
    if (!p) continue;
    if (p.uploaded) newPhotos++;
    photos.push({ thumb: p.thumb, full: p.full, w: p.w, h: p.h, alt: p.alt });
  }

  if (!videos.length && !photos.length) { warn.push(`${event.slug}: no videos or photos yet — left out.`); continue; }
  published.push({ slug: event.slug, title: event.title, date: event.date, dateLabel: event.dateLabel, place: event.place || null, videos, photos });
}
published.sort((a, b) => b.date.localeCompare(a.date));

await upload('media/manifest.json', JSON.stringify({ generatedAt: new Date().toISOString(), events: published }, null, 2),
  'application/json', { cacheControlMaxAge: 60 });
if (!DRY) await fs.writeFile(CACHE_FILE, JSON.stringify(cache, null, 2));

if (PRUNE) {
  const keep = new Set(['media/manifest.json', ...published.flatMap((e) => e.photos.flatMap((p) => [p.full, p.thumb]))]);
  const stale = [];
  let cursor;
  do {
    const page = await list({ prefix: 'media/', cursor });
    stale.push(...page.blobs.map((b) => b.pathname).filter((p) => !keep.has(p)));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  if (stale.length && !DRY) {
    await del(stale);
    for (const [hash, entry] of Object.entries(cache)) if (stale.includes(entry.full)) delete cache[hash];
    await fs.writeFile(CACHE_FILE, JSON.stringify(cache, null, 2));
  }
  console.log(`${DRY ? 'Would delete' : 'Deleted'} ${stale.length} stored photo file(s) no longer listed.`);
}

console.log(`\n${DRY ? 'DRY RUN — nothing uploaded.' : 'Published.'} ${published.length} event(s), ${newPhotos} new photo(s) processed.`);
for (const e of published) console.log(`  • ${e.title} (${e.dateLabel}) — ${e.videos.length} video(s), ${e.photos.length} photo(s) → /media?event=${e.slug}`);
if (warn.length) console.log(`\nNotes:\n${warn.map((w) => `  - ${w}`).join('\n')}`);
