const scope = new URL(self.registration.scope);
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

let guestConnection;
function dashboard(client) {
  const url = new URL(client.url);
  return url.origin === scope.origin && url.pathname.startsWith(scope.pathname) && !url.pathname.startsWith(`${scope.pathname}proxy/`);
}
function disconnectGuest(error = new Error('The VM connection changed')) {
  const connection = guestConnection;
  guestConnection = undefined;
  if (!connection) return;
  connection.port?.postMessage({ method: 'disconnect' });
  connection.port?.close();
  clearTimeout(connection.timer);
  connection.reject?.(error);
  for (const pending of connection.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
  connection.pending.clear();
}
self.addEventListener('message', event => {
  if (event.data?.type === 'guest-reset' && event.source?.url && dashboard(event.source)) disconnectGuest();
});
function connectGuest() {
  if (guestConnection) return guestConnection.ready;
  const connection = { pending: new Map() };
  guestConnection = connection;
  connection.ready = (async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: false });
    const client = clients.find(dashboard);
    if (!client) throw new Error('Open unkernel-compose to connect to the VM.');
    if (guestConnection !== connection) throw new Error('The VM connection changed');
    const channel = new MessageChannel();
    connection.port = channel.port1;
    await new Promise((resolve, reject) => {
      connection.reject = reject;
      // An already-open tab can still run the previous deployment. Negotiate
      // before transferring a request body, so fallback never replays a write.
      connection.timer = setTimeout(() => {
        channel.port1.close(); connection.port = undefined; connection.client = client; resolve();
      }, 1000);
      channel.port1.onmessageerror = () => { if (guestConnection === connection) disconnectGuest(new Error('The VM response could not be decoded')); };
      channel.port1.onmessage = ({ data }) => {
        if (data.type === 'ready') { clearTimeout(connection.timer); resolve(); return; }
        const pending = connection.pending.get(data.id);
        if (!pending) return;
        connection.pending.delete(data.id); clearTimeout(pending.timer);
        data.error ? pending.reject(new Error(data.error)) : pending.resolve(data.result);
      };
      client.postMessage({ type: 'guest-connect' }, [channel.port2]);
    });
    connection.reject = undefined;
    return connection;
  })().catch(error => {
    if (guestConnection === connection) disconnectGuest(error);
    throw error;
  });
  return connection.ready;
}
async function requestGuest(params) {
  const connection = await connectGuest(), id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let channel;
    const finish = (error, result) => {
      clearTimeout(timer); channel?.port1.close(); connection.pending.delete(id);
      error ? reject(error) : resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('Guest request timed out')), 65000);
    connection.pending.set(id, { timer, resolve: result => finish(null, result), reject: error => finish(error) });
    try {
      if (connection.client) {
        channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => finish(data.error ? new Error(data.error) : null, data.result);
        connection.client.postMessage({ type: 'guest-fetch', params }, [channel.port2, ...(params.body ? [params.body] : [])]);
      } else {
        // After setup the service worker talks directly to the VM worker;
        // request bodies do not visit the dashboard or coordinator per fetch.
        connection.port.postMessage({ id, method: 'fetch', params }, params.body ? [params.body] : []);
      }
    } catch (error) { finish(error); }
  });
}

async function guestFetch(event, match) {
  const request = event.request;
  try {
    const requestHeaders = [...request.headers].filter(([name]) => !['cookie', 'authorization', 'host', 'connection'].includes(name.toLowerCase()));
    const requestBody = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
    const result = await requestGuest({ port: Number(match[1]), path: `/${match[2] || ''}${new URL(request.url).search}`, method: request.method, headers: requestHeaders, body: requestBody });
    const headers = new Headers(result.headers);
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
