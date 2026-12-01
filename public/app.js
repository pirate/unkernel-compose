import { Terminal } from './vendor/xterm.mjs';
import { FitAddon } from './vendor/addon-fit.mjs';
import { ComposeClient, routeGuestRequests } from './client.js';
import { mountFileViewer } from './file-viewer.js';
import { mountBenchmark } from './benchmark.js';

const $ = selector => document.querySelector(selector);
const terminal = new Terminal({ fontSize: 14, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', convertEol: true,
  cursorBlink: true, scrollback: 5000, theme: { background: '#0c1014', foreground: '#d3dce5', cursor: '#93aaca', green: '#a9b8cc' } });
const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open($('#terminal')); fit.fit();
let client, benchmark, current = { status: 'Stopped' }, rendered = '';
function error(err) { $('#error').hidden = false; $('#error').textContent = err.message || String(err); }
async function run(fn) {
  $('#error').hidden = true;
  try { return await fn(); } catch (err) { error(err); }
}
function saveDraft() { localStorage.setItem('unkernel-compose-draft', JSON.stringify({ yaml: $('#yaml').value, project: $('#project').value })); }
function loadDraft() {
  const draft = JSON.parse(localStorage.getItem('unkernel-compose-draft') || 'null');
  if (draft) { $('#yaml').value = draft.yaml; $('#project').value = draft.project; }
  return draft;
}
async function example() {
  const response = await fetch('./compose.yaml');
  if (!response.ok) throw new Error(`Example: HTTP ${response.status}`);
  $('#yaml').value = await response.text(); saveDraft();
}
function render(state) {
  const previousStatus = current.status;
  current = state;
  const running = state.status === 'Running', busy = state.busy;
  $('#status').textContent = state.status;
  $('#status-dot').classList.toggle('running', running);
  $('#resources').textContent = `${state.cpus || 0} ${state.cpus === 1 ? 'CPU' : 'CPUs'}${state.memoryMiB ? ` · ${state.memoryMiB / 1024} GiB` : ''}`;
  $('#tabs').textContent = `${state.tabs} ${state.tabs === 1 ? 'tab' : 'tabs'}`;
  if (state.storage) $('#storage').textContent = `Images and volumes persist in ${state.storage}.`;
  $('#start').disabled = state.status !== 'Stopped';
  $('#stop').disabled = !running || busy;
  for (const id of ['cpus', 'memory', 'wisp']) $(`#${id}`).disabled = state.status !== 'Stopped';
  for (const button of document.querySelectorAll('[data-compose], #refresh')) button.disabled = !running || busy;
  if (running || state.status === 'Stopped') $('#progress').textContent = busy ? 'Running Docker command…' : '';
  if (state.error) error(new Error(state.error));
  else if (state.status === 'Loading' || (running && previousStatus !== 'Running')) $('#error').hidden = true;
  const containers = state.containers || [];
  // Wait for both published application ports; a running VM alone does not
  // imply that Compose has finished installing and starting the example.
  benchmark?.setAvailable(running && [3000, 8000].every(port => containers.some(container =>
    container.State === 'running' && container.Ports.includes(`:${port}->`))));
  $('#count').textContent = containers.length;
  const signature = JSON.stringify([containers, busy, running]);
  if (signature === rendered) return;
  rendered = signature;
  if (!containers.length) {
    $('#containers').innerHTML = '<div class="empty"><span class="empty-icon">▤</span><h3>Your containers appear here</h3><p>Start the VM, then run a Compose stack<br>or use <code>docker run</code> in the terminal.</p></div>';
    return;
  }
  $('#containers').replaceChildren(...containers.map(container => {
    const card = document.createElement('article'); card.className = 'container';
    const top = document.createElement('div'); top.className = 'container-top';
    const name = document.createElement('h3'); name.textContent = container.Names;
    const status = document.createElement('span'); status.className = `state ${container.State === 'running' ? '' : 'stopped'}`; status.textContent = container.State;
    top.append(name, status);
    const image = document.createElement('p'); image.className = 'image'; image.textContent = container.Image;
    const detail = document.createElement('div'); detail.className = 'detail'; detail.textContent = container.Status;
    const actions = document.createElement('div'); actions.className = 'container-actions';
    for (const action of [container.State === 'running' ? 'stop' : 'start', 'restart', 'logs']) {
      const button = document.createElement('button'); button.textContent = action[0].toUpperCase() + action.slice(1); button.disabled = busy || !running;
      button.onclick = () => run(() => client.call('container', { id: container.ID, action })); actions.append(button);
    }
    for (const port of new Set([...container.Ports.matchAll(/:(\d+)->/g)].map(match => match[1]))) {
      const link = document.createElement('a'); link.className = 'port'; link.textContent = `:${port}`;
      link.href = `./view.html?port=${port}`; link.target = '_blank'; link.rel = 'noopener'; actions.append(link);
    }
    card.append(top, image, detail, actions); return card;
  }));
}

await run(async () => {
  if (!loadDraft()) await example();
  if (!('SharedWorker' in window)) throw new Error('Open this app in a browser with SharedWorker support.');
  if (typeof WebAssembly.Suspending !== 'function') throw new Error('Open this app in a browser with WebAssembly JSPI support.');
  const registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
  await navigator.serviceWorker.ready;
  // Pages cannot set COOP/COEP headers. The service worker supplies them on
  // the next navigation; reload only once so a browser failure remains visible.
  if (!crossOriginIsolated && !sessionStorage.getItem('unkernel-compose-isolation')) {
    sessionStorage.setItem('unkernel-compose-isolation', '1');
    if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    location.reload(); return;
  }
  if (!crossOriginIsolated) throw new Error('Shared CPU memory requires Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.');
  sessionStorage.removeItem('unkernel-compose-isolation');
  client = new ComposeClient();
  mountFileViewer(client, $('#files'));
  benchmark = mountBenchmark({ proxyBase: new URL('./', location.href).href, available: false, async prepare() {
    // Docker publishes ports before npm finishes installing. Probe the actual
    // benchmark handlers before timing writes; GET returns 405 without changing
    // database state. Keep startup time out of the latency measurements.
    for (let attempt = 0; attempt < 60; attempt++) {
      if (current.status !== 'Running') throw new Error('Start the VM to run the benchmark.');
      const responses = await Promise.allSettled([3000, 8000].map(port =>
        client.call('fetch', { port, path: '/benchmark/redis/' }, 10000)));
      if (responses.every(result => result.status === 'fulfilled' && result.value.status === 405)) return;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    throw new Error('Node and Django are still starting. Run the benchmark again when they are ready.');
  } });
  client.addEventListener('state', ({ data }) => render(data));
  client.addEventListener('output', ({ data }) => terminal.write(data.text));
  client.addEventListener('progress', ({ data }) => { $('#progress').textContent = data.message; });
  client.addEventListener('error', ({ data }) => error(new Error(data.message)));
  terminal.onData(text => { if (current.status === 'Running') run(() => client.call('input', { text })); });
  new ResizeObserver(() => { fit.fit(); if (current.status === 'Running') client.call('resize', { cols: terminal.cols, rows: terminal.rows }).catch(error); }).observe($('#terminal'));
  // A service worker cannot own a long-lived VM. It forwards fetch events
  // through any living app tab to the SharedWorker that owns this one machine.
  routeGuestRequests(client);
  window.addEventListener('pagehide', () => client.close());
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  setInterval(() => { if (current.status === 'Running' && !current.busy && !document.hidden) client.call('refresh').catch(error); }, 15000);
  $('#start').onclick = () => run(async () => { navigator.storage.persist().catch(() => {}); await client.call('boot', { cpus: Number($('#cpus').value), memoryMiB: Number($('#memory').value), wisp: $('#wisp').value }); terminal.focus(); });
  $('#stop').onclick = () => run(() => client.call('stop'));
  $('#refresh').onclick = () => run(() => client.call('refresh'));
  for (const button of document.querySelectorAll('[data-compose]')) button.onclick = () => run(() => client.call('compose', { yaml: $('#yaml').value, project: $('#project').value, action: button.dataset.compose }));
});
$('#clear').onclick = () => terminal.clear();
$('#example').onclick = () => run(example);
$('#file').onchange = () => run(async () => {
  const file = $('#file').files[0]; if (!file) return;
  if (file.size > 1024 * 1024) throw new Error('Compose file exceeds 1 MiB');
  $('#yaml').value = await file.text(); saveDraft();
});
$('.file-button').onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('#file').click(); } };
$('#yaml').oninput = $('#project').oninput = saveDraft;
$('#yaml').onkeydown = event => {
  if (event.key !== 'Tab') return;
  event.preventDefault(); const text = $('#yaml');
  text.setRangeText('  ', text.selectionStart, text.selectionEnd, 'end'); saveDraft();
};
window.addEventListener('storage', event => { if (event.key === 'unkernel-compose-draft') run(loadDraft); });
