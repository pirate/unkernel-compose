import { startDocker } from './docker.js';
import { createFilesystem } from './filesystem.js';
import { BaseDisk, HttpBase, createKernel, loadKernelModule, bundledBoot, openDataDisk, dataDiskInfo, migrateDataDisk, wispBackend } from './vendor/unkernel/web.mjs';

const ports = new Set();
let vm, shell, disk, filesystem, booting, releaseLock, queue = Promise.resolve();
let state = { status: 'Stopped', cpus: 0, containers: [], project: 'compose', busy: false };
let transcript = '';
function broadcast(message) { for (const port of ports) port.postMessage(message); }
function update(values = {}) { Object.assign(state, values); broadcast({ type: 'state', ...state, tabs: ports.size }); }
function output(text) { transcript = (transcript + text).slice(-128000); broadcast({ type: 'output', text }); }
function serial(fn) {
  // Compose mutations from separate tabs must not interleave file replacement
  // and reconciliation. A rejected command must not poison the next operation.
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}
async function command(file, args, input) {
  const result = await vm.exec(file, args, { user: 'root', input, timeout: 120000, maxBuffer: 8 * 1024 ** 2 });
  if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || `Process exited ${result.exitCode}`);
  return result.stdout;
}
async function docker(args) {
  const process = await vm.spawn('/usr/bin/docker', args, { user: 'root', pty: false, env: { DOCKER_CLI_HINTS: 'false', COMPOSE_ANSI: 'never' } });
  const decoder = () => {
    const d = new TextDecoder();
    return new WritableStream({ write(bytes) { output(d.decode(bytes, { stream: true })); } });
  };
  await process.stdin.close();
  await Promise.all([process.stdout.pipeTo(decoder()), process.stderr.pipeTo(decoder())]);
  const result = await process.ended;
  if (result.code !== 0) throw new Error(`docker ${args[0]} exited ${result.code ?? result.signal}`);
}
async function refresh() {
  if (!vm || state.status !== 'Running') return;
  // Starting the Go CLI on every dashboard poll spends emulated CPU time on
  // process initialization. Read the same Engine through its existing Unix
  // socket so status polling leaves more CPU time for the running containers.
  const json = await command('/usr/bin/curl', ['--silent', '--show-error', '--fail', '--max-time', '10', '--unix-socket', '/var/run/docker.sock', 'http://localhost/containers/json?all=1']);
  const containers = JSON.parse(json).map(container => ({
    ID: container.Id, Names: container.Names.map(name => name.replace(/^\//, '')).join(','),
    Image: container.Image, State: container.State, Status: container.Status,
    Ports: container.Ports.map(port => port.PublicPort
      ? `${port.IP || '0.0.0.0'}:${port.PublicPort}->${port.PrivatePort}/${port.Type}`
      : `${port.PrivatePort}/${port.Type}`).join(', '),
  }));
  update({ containers, cpus: vm.stats().cpus });
  return containers;
}
async function boot({ cpus = 4, memoryMiB = 1536, wisp = 'wss://tlsnotary.archivebox.io/wisp/' } = {}) {
  if (booting) return booting;
  if (vm) return state;
  if (![1, 2, 4, 8].includes(cpus) || ![512, 1024, 1536, 2048, 4096].includes(memoryMiB)) throw new Error('Invalid VM size');
  if (!/^wss:\/\//.test(wisp)) throw new Error('Use a wss:// Wisp URL');
  booting = (async () => {
    update({ status: 'Loading', busy: true, error: '' });
    // Hold an origin-wide lock for the VM lifetime so owner changes and old
    // deployments never write the same ext4 disk. A closing worker may need a
    // moment to release it, so a replacement waits instead of racing recovery.
    await new Promise((resolve, reject) => {
      navigator.locks.request('unkernel-compose-disk', { signal: AbortSignal.timeout(15000) }, async lock => {
        await new Promise(release => { releaseLock = release; resolve(); });
      }).catch(reject);
    });
    const response = await fetch('./image.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Image metadata: HTTP ${response.status}`);
    const image = await response.json(), parts = new Map();
    async function readPart(index, offset, length) {
      const url = new URL(`./docker-${image.sha256}.erofs.${index}`, import.meta.url).href;
      const size = Math.min(image.partSize, image.size - index * image.partSize);
      if (!parts.has(index)) parts.set(index, { http: HttpBase.open(url, { strict: true, prefetch: false }) });
      const part = parts.get(index);
      if (!part.full) {
        try {
          const http = await part.http;
          if (http.size !== size) throw new Error('Incomplete base image');
          return await http.read(offset, length);
        } catch (error) {
          // Pages redeploys change ETags even for immutable, identical bytes.
          // Recover a failed range by validating the complete bounded part,
          // rather than exposing a transient CDN failure as a guest I/O error.
          output(`\r\nRetrying image part ${index + 1}: ${error.message}\r\n`);
        }
      }
      part.full ||= (async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            const response = await fetch(url, { cache: 'reload', signal: AbortSignal.timeout(60000) });
            if (!response.ok) throw new Error(`Image part: HTTP ${response.status}`);
            const bytes = new Uint8Array(await response.arrayBuffer());
            const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
            if (bytes.length !== size || digest !== image.partHashes?.[index]) throw new Error('Base image part hash mismatch');
            part.http = undefined;
            return bytes;
          } catch (error) {
            if (attempt === 2) throw error;
            await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
          }
        }
      })();
      return (await part.full).subarray(offset, offset + length);
    }
    let diskBytes = 0, lastProgress = 0;
    const base = {
      size: image.size, identity: `sha256:${image.sha256}`,
      async read(offset, length) {
        const bytes = new Uint8Array(length);
        for (let copied = 0; copied < length;) {
          const index = Math.floor((offset + copied) / image.partSize);
          const local = (offset + copied) % image.partSize;
          const count = Math.min(length - copied, image.partSize - local);
          bytes.set(await readPart(index, local, count), copied);
          copied += count;
        }
        diskBytes += length;
        if (performance.now() - lastProgress > 200) {
          broadcast({ type: 'progress', message: `Streaming base image · ${(diskBytes / 1024 ** 2).toFixed(1)} MiB read` });
          lastProgress = performance.now();
        }
        return bytes;
      },
    };
    const kernel = await loadKernelModule(new URL('./vendor/unkernel/unkernel.wasm', import.meta.url), {
      smp: cpus > 1,
      onProgress({ loaded, total }) { broadcast({ type: 'progress', message: `Loading kernel · ${(loaded / 1024 ** 2).toFixed(1)} / ${(total / 1024 ** 2).toFixed(1)} MiB` }); },
    });
    const saved = await dataDiskInfo({ name: 'unkernel-compose', backend: 'opfs' });
    const previous = await dataDiskInfo({ name: 'unkernel-compose' });
    // Move the existing ext4 blocks with Unkernel's migration API. It fences
    // the old store only after copying, so an interrupted move can be retried
    // without replacing the user's database or image layers with a fresh disk.
    if (!saved.complete && previous.complete && !previous.fenced) {
      update({ status: 'Moving storage to OPFS' });
      await migrateDataDisk({ name: 'unkernel-compose', onProgress({ done, total }) {
        broadcast({ type: 'progress', message: `Moving storage to OPFS · ${Math.round(100 * done / Math.max(total, 1))}%` });
      } });
    }
    disk = await openDataDisk({ template: bundledBoot(kernel).datadisk, name: 'unkernel-compose', backend: 'opfs', size: 8 * 1024 ** 3,
      onError(error) { update({ error: `Disk write failed: ${error.message}` }); } });
    vm = await createKernel({ kernel, distro: new BaseDisk(base), disks: [disk], cpus, memoryMiB, net: wispBackend(wisp) });
    filesystem = createFilesystem(vm);
    if (vm.stats().cpus !== cpus) throw new Error(`Requested ${cpus} CPUs, but this browser provided ${vm.stats().cpus}. Choose 1 CPU or use a browser with shared WebAssembly memory.`);
    vm.onOutput(bytes => output(new TextDecoder().decode(bytes)));
    update({ status: 'Starting Docker' });
    await startDocker(vm, output);
    output(await command('/usr/bin/docker', ['compose', 'version']));
    await command('/bin/mkdir', ['-p', '/root/compose']);
    // A graceful VM stop uses docker stop to flush database journals. Docker's
    // unless-stopped policy remembers that as a manual stop, so restore only
    // the containers that were running when the user stopped the whole VM.
    const suspended = await vm.exec('/bin/cat', ['/root/compose/.running-container-ids'], { user: 'root' });
    if (suspended.exitCode === 0) {
      const ids = suspended.stdout.trim().split(/\s+/).filter(Boolean);
      if (ids.some(id => !/^[a-f0-9]{12,64}$/.test(id))) throw new Error('Invalid saved container IDs');
      if (ids.length) await command('/usr/bin/docker', ['start', ...ids]);
      await command('/bin/rm', ['/root/compose/.running-container-ids']);
      await vm.sync();
    }
    shell = await vm.spawn('/bin/bash', ['--login'], { user: 'root', cols: 110, rows: 26, env: { PS1: '\\u@unkernel:\\w\\$ ' } });
    const decoder = new TextDecoder();
    shell.output.pipeTo(new WritableStream({ write(bytes) { output(decoder.decode(bytes, { stream: true })); } })).catch(error => output(`\r\n${error.message}\r\n`));
    update({ status: 'Running', cpus: vm.stats().cpus, memoryMiB, storage: 'OPFS', busy: false, error: '' });
    await refresh();
    return state;
  })().catch(error => {
    vm?.stop(); disk?.close(); disk = undefined; vm = undefined; shell = undefined; filesystem = undefined; releaseLock?.(); releaseLock = undefined;
    update({ status: 'Stopped', busy: false, error: error.message });
    throw error;
  }).finally(() => { booting = undefined; });
  return booting;
}

const methods = {
  boot,
  async files(params) {
    if (state.status !== 'Running') throw new Error('Start the VM to browse its files');
    return filesystem(params);
  },
  async refresh() { return serial(refresh); },
  async input({ text }) { if (shell) await shell.write(text); },
  async resize({ cols, rows }) { shell?.resize(cols, rows); },
  async compose({ yaml, action = 'up', project = 'compose' }) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project)) throw new Error('Use lowercase letters, digits, hyphens or underscores for the project name');
    if (!['up', 'down', 'pull', 'logs', 'config'].includes(action)) throw new Error('Invalid Compose action');
    if (typeof yaml !== 'string' || yaml.length > 1024 * 1024) throw new Error('Compose file exceeds 1 MiB');
    return serial(async () => {
      if (state.status !== 'Running') throw new Error('Start the VM first');
      update({ busy: true, project });
      try {
        // Pass YAML on stdin, never interpolate it into a shell command. Each
        // project gets a stable directory so relative paths and volumes persist.
        const directory = `/root/compose/${project}`;
        await command('/bin/mkdir', ['-p', directory]);
        // Ship the normal bind-mounted example project alongside its Compose
        // file. Keep guest edits intact when the same stack is reconciled again.
        const exampleFiles = await fetch('./examples.json').then(response => {
          if (!response.ok) throw new Error(`Example files: HTTP ${response.status}`);
          return response.json();
        });
        for (const [path, contents] of Object.entries(exampleFiles)) {
          if (!/^[a-zA-Z0-9_./-]+$/.test(path) || path.split('/').includes('..')) throw new Error('Invalid example path');
          const target = `${directory}/${path}`;
          const exists = await vm.exec('/usr/bin/test', ['-e', target], { user: 'root' });
          if (exists.exitCode === 0) continue;
          await command('/bin/mkdir', ['-p', target.slice(0, target.lastIndexOf('/'))]);
          await command('/usr/bin/tee', [target], contents);
        }
        await command('/usr/bin/tee', [`${directory}/compose.yaml`], yaml);
        const args = ['compose', '--project-directory', directory, '-p', project, '-f', `${directory}/compose.yaml`];
        await command('/usr/bin/docker', [...args, 'config', '-q']);
        output(`\r\n$ docker compose -p ${project} ${action}\r\n`);
        await docker([...args, action, ...(action === 'up' ? ['-d', '--remove-orphans'] : action === 'logs' ? ['--tail', '100', '--no-color'] : [])]);
        await vm.sync();
        await refresh();
      } finally { update({ busy: false }); }
    });
  },
  async container({ id, action }) {
    if (!/^[a-f0-9]{12,64}$/.test(id) || !['start', 'stop', 'restart', 'logs'].includes(action)) throw new Error('Invalid container action');
    return serial(async () => {
      if (state.status !== 'Running') throw new Error('Start the VM first');
      update({ busy: true });
      try { await docker([action, ...(action === 'logs' ? ['--tail', '100'] : []), id]); await vm.sync(); await refresh(); }
      finally { update({ busy: false }); }
    });
  },
  async stop() {
    return serial(async () => {
      if (booting) await booting;
      if (vm) {
        // Query Docker rather than the periodically refreshed UI: containers
        // may also have been started or stopped from the Linux terminal.
        const ids = (await command('/usr/bin/docker', ['ps', '-q'])).trim().split(/\s+/).filter(Boolean);
        await command('/usr/bin/tee', ['/root/compose/.running-container-ids'], ids.join('\n'));
        await vm.sync();
        if (ids.length) await command('/usr/bin/docker', ['stop', ...ids]);
        await vm.sync();
        await vm.stop();
      }
      disk?.close(); disk = undefined; vm = undefined; shell = undefined; filesystem = undefined; releaseLock?.(); releaseLock = undefined;
      update({ status: 'Stopped', cpus: 0, containers: [], busy: false });
    });
  },
  async fetch({ port, path = '/', method = 'GET', headers = [], body }) {
    if (!vm || state.status !== 'Running') throw new Error('Start the VM first');
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !path.startsWith('/')) throw new Error('Invalid guest address');
    const response = await vm.fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body, signal: AbortSignal.timeout(60000) });
    return { status: response.status, statusText: response.statusText, headers: [...response.headers], body: await response.arrayBuffer() };
  },
};
self.onmessage = ({ ports: [port] }) => {
  if (!port) return;
  ports.add(port);
  port.postMessage({ type: 'output', text: transcript });
  update();
  port.onmessage = async ({ data, ports: transferred }) => {
    if (data.type === 'guest-connect' && transferred[0]) { connectGuest(transferred[0]); return; }
    if (data.method === 'disconnect') { ports.delete(port); port.close(); update(); return; }
    try {
      if (!Object.hasOwn(methods, data.method)) throw new Error('Unknown operation');
      const result = await methods[data.method](data.params || {});
      port.postMessage({ id: data.id, result });
    } catch (error) { port.postMessage({ id: data.id, error: error.message }); }
  };
  port.start();
};

// This channel serves HTTP only. Guest pages cannot acquire the coordinator's
// terminal, Compose or filesystem operations through the proxy connection.
function connectGuest(port) {
  port.onmessage = async ({ data }) => {
    if (data.method === 'disconnect') { port.close(); return; }
    if (data.method !== 'fetch') return;
    try {
      const result = await methods.fetch(data.params);
      port.postMessage({ id: data.id, result }, [result.body]);
    } catch (error) { port.postMessage({ id: data.id, error: error.message }); }
  };
  port.postMessage({ type: 'ready' });
}
