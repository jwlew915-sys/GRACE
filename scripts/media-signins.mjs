// Export media-gate sign-ins that were backed up to the private Blob store (used when the
// Google Sheet webhook isn't set up or fails). Writes media-private/signins.csv (git-ignored).
//   npm run media:signins            -> export
//   npm run media:signins -- --delete -> export, then delete the exported backups from Blob
import { list, get, del } from '@vercel/blob';
import { mkdir, writeFile } from 'node:fs/promises';

if (!process.env.BLOB_READ_WRITE_TOKEN) {
  console.error('BLOB_READ_WRITE_TOKEN is not set (put it in .env.local).');
  process.exit(1);
}

const blobs = [];
let cursor;
do {
  const page = await list({ prefix: 'signins/', cursor });
  blobs.push(...page.blobs);
  cursor = page.hasMore ? page.cursor : undefined;
} while (cursor);

const rows = [];
for (const b of blobs) {
  const res = await get(b.pathname, { access: 'private' });
  if (!res?.stream) continue;
  rows.push(JSON.parse(await new Response(res.stream).text()));
}
rows.sort((a, b) => a.at.localeCompare(b.at));

// Prefix ' on values starting with = + - @ so spreadsheets don't run them as formulas.
const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
const csv = ['Date,Email,Wants GRACE news,Came from page']
  .concat(rows.map((r) => [r.at, r.email, r.news ? 'yes' : 'no', r.page].map(cell).join(',')))
  .join('\r\n');

await mkdir('media-private', { recursive: true });
await writeFile('media-private/signins.csv', csv + '\r\n');
console.log(`Exported ${rows.length} sign-in(s) to media-private/signins.csv`);

if (process.argv.includes('--delete') && blobs.length) {
  await del(blobs.map((b) => b.url));
  console.log(`Deleted ${blobs.length} backup(s) from Blob.`);
}
