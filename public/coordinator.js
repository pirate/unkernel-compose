const clients = new Map(), pending = new Map();
let owner, runtime, bootOptions, running = false, transcript = '';
let state = { status: 'Stopped', cpus: 0, containers: [], busy: false };
function broadcast(data) { for (const port of clients.keys()) port.postMessage(data); }
function publish() { broadcast({ type: 'state', ...state, tabs: clients.size }); }
function elect() {
  if (owner || !clients.size) return;
  owner = clients.keys().next().value;
  owner.postMessage({ type: 'host' });
}
function detach(port) {
  clients.delete(port);
  if (port === owner) {
    runtime?.close(); runtime = undefined; owner = undefined;
    for (const [id, target] of pending) target.postMessage({ id, error: 'The VM owner closed. Reconnecting from the persistent disk.' });
    pending.clear();
    state = { ...state, status: running ? 'Reconnecting' : 'Stopped', busy: running, cpus: 0 };
    elect();
  }
  publish();
}
function connectRuntime(port) {
  runtime = port;
  port.onmessage = ({ data }) => {
    if (data.id) {
      pending.get(data.id)?.postMessage(data); pending.delete(data.id);
      if (data.id === 'restore' && data.error) { running = false; state = { ...state, status: 'Stopped', busy: false, error: data.error }; publish(); }
      return;
    }
    if (data.type === 'state') {
      state = data;
      if (data.status === 'Running') running = true;
      if (data.status === 'Stopped' && data.error) running = false;
      publish();
    } else {
      if (data.type === 'output') transcript = (transcript + data.text).slice(-128000);
      broadcast(data);
    }
  };
  port.start();
  if (running && bootOptions) port.postMessage({ id: 'restore', method: 'boot', params: bootOptions });
}
self.onconnect = ({ ports: [port] }) => {
  port.onmessage = ({ data, ports }) => {
    if (data.method === 'join') {
      clients.set(port, data.clientId);
      port.postMessage({ type: 'output', text: transcript });
      elect(); publish(); return;
    }
    if (data.method === 'disconnect') { detach(port); port.close(); return; }
    if (data.method === 'host' && port === owner && ports[0]) { connectRuntime(ports[0]); return; }
    if (data.method === 'failed' && port === owner) {
      running = false; state = { ...state, status: 'Stopped', busy: false, error: data.error }; publish();
      return;
    }
    if (!clients.has(port) || !runtime) { port.postMessage({ id: data.id, error: 'Connecting to the VM. Try again in a moment.' }); return; }
    if (data.method === 'guest-connect' && ports[0]) { runtime.postMessage({ type: 'guest-connect' }, [ports[0]]); return; }
    if (data.method === 'boot') { bootOptions = data.params; running = true; }
    if (data.method === 'stop') running = false;
    pending.set(data.id, port);
    runtime.postMessage(data);
  };
  port.start();
};
setInterval(async () => {
  const { held } = await navigator.locks.query();
  const alive = new Set(held.map(lock => lock.name));
  for (const [port, id] of clients) if (!alive.has(`unkernel-compose-tab:${id}`)) detach(port);
}, 5000);
