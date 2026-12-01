import http from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createClient } from 'redis';

const backend = process.env.DJANGO_URL || 'http://django:8000';
const database = new pg.Pool({ max: 8, connectionTimeoutMillis: 10000, query_timeout: 15000 });
const cache = createClient({ url: process.env.REDIS_URL });
cache.on('error', error => console.error('Redis:', error.message));
await cache.connect();
await database.query('CREATE TABLE IF NOT EXISTS benchmark_counter (name text PRIMARY KEY, value bigint NOT NULL)');
const template = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
}
http.createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://node').pathname;
    const match = /^\/benchmark\/(postgres|redis)\/$/.exec(path);
    if (match) {
      if (request.method !== 'POST') { json(response, 405, { error: 'Use POST' }); return; }
      const started = performance.now();
      // This is one committed PostgreSQL transaction or one Redis command per
      // HTTP request. No server-side batches, response cache or timer estimate.
      const value = match[1] === 'postgres'
        ? (await database.query("INSERT INTO benchmark_counter (name, value) VALUES ('node', 1) ON CONFLICT (name) DO UPDATE SET value = benchmark_counter.value + 1 RETURNING value")).rows[0].value
        : await cache.incr('benchmark:node');
      json(response, 200, { runtime: 'node', database: match[1], value, databaseMs: performance.now() - started });
      return;
    }
    if (path === '/benchmark.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(await readFile(new URL('./benchmark.js', import.meta.url)));
      return;
    }
    const upstream = await fetch(`${backend}/api/`, { signal: AbortSignal.timeout(15000) });
    if (!upstream.ok) throw new Error(`Django returned HTTP ${upstream.status}`);
    const data = { node: process.version, ...await upstream.json() };
    if (path.startsWith('/api/')) { json(response, 200, data); return; }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Unkernel-Compose-Demo': '1' })
      .end(template.replace(/\{\{(\w+)\}\}/g, (_, key) => escape(data[key] ?? '')));
  } catch (error) {
    if (request.url.startsWith('/benchmark/')) { json(response, 503, { error: error.message }); return; }
    response.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '5' }).end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Starting Django</title><style>body{background:#101418;color:#e5eaf0;font:18px system-ui;padding:48px}a{color:#93aaca}</style><h1>Starting Django</h1><p>${escape(error.message)}</p><a href="./">Try again</a>`);
  }
}).listen(3000, '0.0.0.0', () => console.log('Node frontend listening on :3000'));
