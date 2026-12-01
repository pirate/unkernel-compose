import { ComposeClient, routeGuestRequests } from './client.js';

const port = Number(new URL(location.href).searchParams.get('port'));
const state = document.querySelector('#state'), frame = document.querySelector('#app');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
const client = new ComposeClient();
routeGuestRequests(client);
let loaded = false;
client.addEventListener('state', ({ data }) => {
  state.textContent = `Port ${port} · ${data.status} · ${data.tabs} tabs`;
  if (data.status === 'Reconnecting') loaded = false;
  if (data.status === 'Running' && !loaded) { loaded = true; frame.src = `./proxy/${port}/`; }
});
client.addEventListener('error', ({ data }) => { state.textContent = data.message; });
document.querySelector('#reload').onclick = () => { frame.src = `./proxy/${port}/`; };
// The host document owns a SharedWorker connection, so a frontend tab keeps
// the VM alive even after every dashboard tab closes. The sandboxed child
// receives HTTP responses but cannot access the host's runtime or disk.
window.addEventListener('pagehide', () => client.close());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
