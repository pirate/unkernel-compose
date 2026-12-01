const scope = new URL(self.registration.scope);
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function guestFetch(event, match) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: false });
  const client = clients.find(client => {
    const url = new URL(client.url);
    return url.origin === scope.origin && url.pathname.startsWith(scope.pathname) && !url.pathname.startsWith(`${scope.pathname}proxy/`);
  });
  if (!client) return new Response('Open unkernel-compose to connect to the VM.', { status: 503 });
  const channel = new MessageChannel();
  const request = event.request;
  const headers = [...request.headers].filter(([name]) => !['cookie', 'authorization', 'host', 'connection'].includes(name.toLowerCase()));
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
  const message = { type: 'guest-fetch', params: { port: Number(match[1]), path: `/${match[2] || ''}${new URL(request.url).search}`, method: request.method, headers, body } };
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Guest request timed out')); }, 65000);
    channel.port1.onmessage = ({ data }) => { clearTimeout(timer); channel.port1.close(); data.error ? reject(new Error(data.error)) : resolve(data.result); };
  });
  client.postMessage(message, [channel.port2, ...(body ? [body] : [])]);
  try {
    const result = await reply, headers = new Headers(result.headers);
    let body = result.body;
    // Keep arbitrary guest scripts isolated from the VM's origin. The example
    // opts into one host-owned benchmark module, authorised by an unpredictable
    // nonce generated after receiving its HTML. The guest cannot grant that
    // nonce to its own scripts or substitute its own benchmark implementation.
    if (headers.get('X-Unkernel-Compose-Demo') === '1' && headers.get('Content-Type')?.startsWith('text/html')) {
      const nonce = crypto.randomUUID();
      const html = new TextDecoder().decode(body).replace('<script type="module" src="./benchmark.js"></script>', '');
      body = `${html}<script type="module" nonce="${nonce}" src="${new URL('benchmark.js', scope).href}"></script>`;
      headers.set('Content-Security-Policy', `sandbox allow-same-origin allow-scripts allow-forms allow-downloads; script-src 'nonce-${nonce}'; object-src 'none'; base-uri 'none'`);
    } else headers.set('Content-Security-Policy', "sandbox allow-same-origin allow-forms allow-downloads; script-src 'none'; object-src 'none'; base-uri 'none'");
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    // Permit the preview wrapper to embed the response while CSP prevents
    // guest scripts from reaching the host's control channel or storage.
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    headers.delete('set-cookie'); headers.delete('content-length');
    return new Response(request.method === 'HEAD' || [204, 205, 304].includes(result.status) ? null : body, { status: result.status, statusText: result.statusText, headers });
  } catch (error) { return new Response(error.message, { status: 502 }); }
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin) return;
  const relative = url.pathname.slice(scope.pathname.length);
  const proxy = /^proxy\/(\d+)(?:\/(.*))?$/.exec(relative);
  if (url.pathname.startsWith(scope.pathname) && proxy) { event.respondWith(guestFetch(event, proxy)); return; }
  if (event.request.cache === 'only-if-cached' && event.request.mode !== 'same-origin') return;
  event.respondWith((async () => {
    const response = await fetch(event.request);
    if (response.status === 0) return response;
    const headers = new Headers(response.headers);
    headers.set('Document-Isolation-Policy', 'isolate-and-require-corp');
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  })());
});
