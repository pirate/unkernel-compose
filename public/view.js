import { ComposeClient, routeGuestRequests } from './client.js';

const port = Number(new URL(location.href).searchParams.get('port'));
const state = document.querySelector('#state'), frame = document.querySelector('#app');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
const client = new ComposeClient();
routeGuestRequests(client);
let loaded = false;
let generation = 0;
async function openApplication() {
  const attempt = ++generation;
  // Docker can accept commands before restart-policy containers have bound
  // their ports. Probe through the same route before navigating the iframe,
  // otherwise Chromium can retain an error page after a successful VM reboot.
  for (let tries = 0; tries < 120 && attempt === generation; tries++) {
    try {
      const response = await client.call('fetch', { port, path: '/' }, 65000);
      if (attempt !== generation) return;
      if (response.status < 500) { frame.src = `./proxy/${port}/`; return; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  if (attempt === generation) state.textContent = `Port ${port} · Waiting for the application`;
}
client.addEventListener('state', ({ data }) => {
  state.textContent = `Port ${port} · ${data.status} · ${data.tabs} ${data.tabs === 1 ? 'tab' : 'tabs'}`;
  if (data.status !== 'Running' && loaded) { loaded = false; generation++; }
  if (data.status === 'Running' && !loaded) { loaded = true; openApplication(); }
});
client.addEventListener('error', ({ data }) => { state.textContent = data.message; });
document.querySelector('#reload').onclick = openApplication;
// The host document owns a SharedWorker connection, so a frontend tab keeps
// the VM alive even after every dashboard tab closes. The sandboxed child
// receives HTTP responses but cannot access the host's runtime or disk.
window.addEventListener('pagehide', () => client.close());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
