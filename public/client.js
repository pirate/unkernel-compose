// All same-origin tabs address this exact URL/name, so the browser creates one
// owner. A Web Lock in the worker also fences old deployments from the disk.
export class ComposeClient extends EventTarget {
  constructor() {
    super();
    this.worker = new SharedWorker(new URL('./runtime.js', import.meta.url), { type: 'module', name: 'unkernel-compose' });
    this.port = this.worker.port;
    this.pending = new Map();
    this.port.onmessage = ({ data }) => {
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
  }
  call(method, params = {}, timeout = 600000) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out; check the terminal before retrying.`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.port.postMessage({ id, method, params });
    });
  }
  close() { this.port.postMessage({ method: 'disconnect' }); this.port.close(); }
}
