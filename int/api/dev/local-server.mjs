/*
 * Yerel deneme sunucusu: statik siteyi ve gerçek Worker kodunu (../src/index.js) bu bilgisayarda çalıştırır.
 * Cloudflare gerekmez: D1 yerine node:sqlite, Access yerine burada üretilen anahtarla imzalı kimlik kullanılır.
 * Yalnızca 127.0.0.1'i dinler. Canlı veriye dokunmaz.
 *
 *   node int/api/dev/local-server.mjs --db ~/yol/yerel.sqlite [--seed ~/yol/seed.json] [--port 8788] [--admin] [--no-rates]
 *
 * --seed   Ayarlar > JSON içe aktar ile aynı biçim: {"docs":[{collection,id,data}]}. Yalnızca boş veritabanına yazılır.
 *          Gerçek rakam içeriyorsa dosyayı ve veritabanını repo DIŞINDA tut (repo herkese açık).
 * --admin  Sayfayı yönetici olarak açar; yoksa "Veri girebilir" rolüyle.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..', '..');
const { values: opt } = parseArgs({
  options: { db: { type: 'string' }, seed: { type: 'string' }, port: { type: 'string', default: '8788' }, admin: { type: 'boolean' }, 'no-rates': { type: 'boolean' } },
});
if (!opt.db) { console.error('--db gerekli (repo dışında bir .sqlite yolu)'); process.exit(2); }
const inRepo = (p) => !path.relative(ROOT, path.resolve(p)).startsWith('..');
for (const p of [opt.db, opt.seed]) if (p && inRepo(p)) { console.error('Bu dosya repo içinde olamaz: ' + p); process.exit(2); }

const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'finance-local-')), 'worker.mjs');
fs.copyFileSync(path.join(here, '..', 'src', 'index.js'), tmp);
const worker = (await import(pathToFileURL(tmp).href)).default;

/* Access taklidi */
const TEAM = 'local.invalid', AUD = 'local', EMAIL = 'yerel@localhost';
const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'local' };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url) === 'https://' + TEAM + '/cdn-cgi/access/certs') return new Response(JSON.stringify({ keys: [jwk] }));
  if (String(url).startsWith('https://www.tcmb.gov.tr/')) return realFetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  throw new Error('Yerel sunucu bu adrese gitmez: ' + url);
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
async function jwt(email) {
  const body = b64({ alg: 'RS256', kid: 'local' }) + '.' + b64({ iss: 'https://' + TEAM, aud: [AUD], exp: Math.floor(Date.now() / 1000) + 600, email });
  return body + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(body))).toString('base64url');
}

/* D1 taklidi */
fs.mkdirSync(path.dirname(path.resolve(opt.db)), { recursive: true });
const db = new DatabaseSync(path.resolve(opt.db));
db.exec(fs.readFileSync(path.join(here, '..', 'schema.sql'), 'utf8'));
const DB = {
  prepare: (sql) => ({
    bind: (...a) => ({
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...a).changes) } }),
      first: async () => db.prepare(sql).get(...a) || null,
      all: async () => ({ results: db.prepare(sql).all(...a) }),
    }),
  }),
  batch: async (list) => { for (const s of list) await s.run(); },
};
const env = { DB, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: opt.admin ? EMAIL + ',seed@localhost' : 'seed@localhost' };

async function api(method, url, body, email = EMAIL) {
  return worker.fetch(new Request('http://localhost' + url, { method, headers: { 'Cf-Access-Jwt-Assertion': await jwt(email) }, body }), env, {});
}
if (opt.seed && !db.prepare('SELECT 1 FROM docs LIMIT 1').get()) {
  const r = await api('POST', '/int/api/_import', fs.readFileSync(opt.seed, 'utf8'), 'seed@localhost');
  console.log('Seed:', r.status, await r.text());
}
if (!opt['no-rates']) console.log('TCMB kuru:', await (await api('POST', '/int/api/_rates/refresh', undefined, 'seed@localhost')).text());

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const PORT = Number(opt.port);
http.createServer(async (req, res) => {
  try {
    // Başka bir sitenin tarayıcı üzerinden bu sunucuya yazmasını engeller.
    if (!['localhost:' + PORT, '127.0.0.1:' + PORT].includes(req.headers.host) || (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) { res.writeHead(403).end(); return; }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/int/api')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const r = await api(req.method, url.pathname, chunks.length ? Buffer.concat(chunks) : undefined);
      res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    let f = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!path.resolve(f).startsWith(ROOT + path.sep) || path.relative(ROOT, f).split(path.sep).some((s) => s.startsWith('.'))) { res.writeHead(404).end(); return; }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(404).end('404'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(fs.readFileSync(f));
  } catch (e) { res.writeHead(500).end(String((e && e.message) || e)); }
}).listen(PORT, '127.0.0.1', () => console.log('Hazır: http://localhost:' + PORT + '/int/finance_dashboard/#basabas'));
