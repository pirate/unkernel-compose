// Every tab connects to one coordinator. The elected tab starts the dedicated
// worker because browsers do not expose nested Worker or shared memory inside
// a SharedWorker. Only the elected worker opens the persistent VM disk.
export class ComposeClient extends EventTarget {
  constructor() {
    super();
    this.worker = new SharedWorker(new URL('./coordinator.js', import.meta.url), { type: 'module', name: 'unkernel-compose' });
    this.port = this.worker.port;
    this.pending = new Map();
    this.port.onmessage = ({ data }) => {
      if (data.type === 'host') {
        this.runtime?.terminate();
        this.runtime = new Worker(new URL('./runtime.js', import.meta.url), { type: 'module', name: 'unkernel-compose' });
        const channel = new MessageChannel();
        this.runtime.postMessage({}, [channel.port1]);
        this.port.postMessage({ method: 'host' }, [channel.port2]);
        this.runtime.onerror = () => this.port.postMessage({ method: 'failed', error: 'The VM worker stopped unexpectedly.' });
        return;
      }
      if (data.id) {
        const request = this.pending.get(data.id);
        if (!request) return;
        this.pending.delete(data.id);
        clearTimeout(request.timer);
        data.error ? request.reject(new Error(data.error)) : request.resolve(data.result);
      } else this.dispatchEvent(new MessageEvent(data.type, { data }));
    };
    this.worker.onerror = () => this.dispatchEvent(new MessageEvent('error', { data: { message: 'The shared runtime could not load. Reload to reconnect.' } }));
    this.port.start();
    const clientId = crypto.randomUUID();
    // A tab's Web Lock disappears even if it crashes without pagehide. Querying
    // locks also avoids heartbeat timeouts evicting a throttled background tab.
    navigator.locks.request(`unkernel-compose-tab:${clientId}`, async () => {
      this.port.postMessage({ method: 'join', clientId });
      await new Promise(resolve => { this.release = resolve; });
    });
  }
  call(method, params = {}, timeout = 600000) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out; check the terminal before retrying.`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.port.postMessage({ id, method, params });
    });
  }
  close() { this.runtime?.terminate(); this.release?.(); this.port.postMessage({ method: 'disconnect' }); this.port.close(); }
}

export function routeGuestRequests(client) {
  const handler = ({ data, ports }) => {
    if (data.type === 'guest-connect' && ports[0]) { client.port.postMessage({ method: 'guest-connect' }, [ports[0]]); return; }
    if (data.type !== 'guest-fetch' || !ports[0]) return;
    client.call('fetch', data.params, 65000).then(result => ports[0].postMessage({ result }, [result.body]), error => ports[0].postMessage({ error: error.message }));
  };
  navigator.serviceWorker.addEventListener('message', handler);
  const reset = ({ data }) => {
    if (['Stopped', 'Loading', 'Reconnecting'].includes(data.status)) navigator.serviceWorker.controller?.postMessage({ type: 'guest-reset' });
  };
  client.addEventListener('state', reset);
  return () => {
    navigator.serviceWorker.removeEventListener('message', handler);
    client.removeEventListener('state', reset);
  };
}
