// Refresh the ?v=<hash> cache-busting queries in index.html after replacing a vendored file or a GLB.
// Usage: node tools/stamp.mjs   (files served with ?v= are cached for a year as immutable, see vercel.json)
import fs from 'node:fs';
import crypto from 'node:crypto';
const html = 'index.html';
let s = fs.readFileSync(html, 'utf8');
const changed = new Set();
s = s.replace(/((?:\.\/)?(?:vendor|assets)\/[\w./-]+)\?v=([0-9a-f]{8})/g, (all, file, old) => {
  const p = file.replace(/^\.\//, '');
  if (!fs.existsSync(p)) return all;
  const h = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex').slice(0, 8);
  if (h !== old) changed.add(`${p}: ${old} -> ${h}`);
  return `${file}?v=${h}`;
});
fs.writeFileSync(html, s);
console.log(changed.size ? [...changed].join('\n') : 'All ?v= hashes up to date.');
