import http from 'node:http';

const backend = process.env.DJANGO_URL || 'http://django:8000';
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
http.createServer(async (request, response) => {
  try {
    const upstream = await fetch(`${backend}/api/`, { signal: AbortSignal.timeout(15000) });
    if (!upstream.ok) throw new Error(`Django returned HTTP ${upstream.status}`);
    const data = await upstream.json();
    if (request.url.startsWith('/api/')) { response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ node: process.version, ...data })); return; }
    // Server rendering keeps the frontend useful through an isolated browser
    // port preview, without granting container JavaScript the VM owner's origin.
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Node + Django · unkernel-compose</title><style>
      :root{color-scheme:dark;font:16px/1.6 system-ui;background:#101418;color:#e5eaf0}*{box-sizing:border-box}body{max-width:960px;margin:0 auto;padding:64px 24px}small{color:#5ee2a0;font:14px ui-monospace,monospace}h1{font-size:clamp(28px,5vw,44px);letter-spacing:-.04em;line-height:1.15;margin:20px 0}p{color:#a4b3c0}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin:36px 0}.card{padding:24px;border:1px solid #34424c;border-radius:12px;background:#1a2228}.card strong{display:block;font-size:26px;margin:8px 0}.card span{color:#a4b3c0;font-size:14px}a{display:inline-block;background:#5ee2a0;color:#092a1c;text-decoration:none;border-radius:7px;padding:10px 18px;font-weight:600}code{font-size:14px;overflow-wrap:anywhere}footer{margin-top:36px;color:#a4b3c0;font-size:14px}@media(max-width:560px){body{padding:32px 18px}.grid{grid-template-columns:1fr}}
      </style><small>unkernel-compose / live application</small><h1>Four containers.<br>One browser VM.</h1><p>This page is served by Node. Django writes each visit to PostgreSQL and increments a counter in Redis.</p><div class="grid"><div class="card"><span>PostgreSQL · stored visits</span><strong>${escape(data.visits)}</strong><code>${escape(data.postgres)}</code></div><div class="card"><span>Redis · requests</span><strong>${escape(data.requests)}</strong><code>Redis ${escape(data.redis)}</code></div><div class="card"><span>Frontend</span><strong>Node ${escape(process.version)}</strong><code>Port 3000</code></div><div class="card"><span>Backend</span><strong>Django ${escape(data.django)}</strong><code>Container ${escape(data.hostname)}</code></div></div><a href="./">Make another request</a><footer>PostgreSQL session: <code>${escape(data.session)}</code></footer></html>`);
  } catch (error) {
    response.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '5' }).end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Starting Django</title><style>body{background:#101418;color:#e5eaf0;font:18px system-ui;padding:48px}a{color:#5ee2a0}</style><h1>Starting Django</h1><p>${escape(error.message)}</p><a href="./">Try again</a>`);
  }
}).listen(3000, '0.0.0.0', () => console.log('Node frontend listening on :3000'));
