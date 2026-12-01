const button = document.querySelector('#run-benchmark');
const status = document.querySelector('#benchmark-status');
const select = document.querySelector('#concurrency');
const rows = [...document.querySelectorAll('[data-route]')];
const proxy = location.pathname.match(/^(.*\/)proxy\/\d+\//);
let running = false;
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const ms = value => `${value.toFixed(1)} ms`;
function address(runtime, database) {
  // The Django measurements go straight to its published port, so the Node
  // frontend is not an extra hop in the path labelled Browser ↔ Django.
  const port = runtime === 'node' ? 3000 : 8000;
  return proxy ? `${proxy[1]}proxy/${port}/benchmark/${database}/` : `${location.protocol}//${location.hostname}:${port}/benchmark/${database}/`;
}
async function request(runtime, database) {
  const started = performance.now();
  const response = await fetch(address(runtime, database), { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  if (data.runtime !== runtime || data.database !== database || !Number.isFinite(data.databaseMs)) throw new Error('Unexpected benchmark response');
  return { latency: performance.now() - started, database: data.databaseMs };
}
async function measure(row, concurrency) {
  const [runtime, database] = row.dataset.route.split('/');
  row.classList.add('running');
  // Warm each connection before the measured interval. Count every completed
  // operation during that interval; include in-flight requests' completion
  // time in the denominator instead of inflating throughput at the cutoff.
  await Promise.all(Array.from({ length: concurrency }, () => request(runtime, database)));
  const samples = [], started = performance.now(), deadline = started + 5000;
  let failures = 0, lastError;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (performance.now() < deadline && !document.hidden) {
      try { samples.push(await request(runtime, database)); }
      catch (error) { failures++; lastError = error.message; }
    }
  }));
  const elapsed = (performance.now() - started) / 1000;
  if (document.hidden) throw new Error('Keep this tab visible while measuring');
  if (!samples.length) throw new Error(lastError || 'No completed requests');
  const latencies = samples.map(sample => sample.latency).sort((a, b) => a - b);
  const percentile = fraction => latencies[Math.max(0, Math.ceil(latencies.length * fraction) - 1)];
  row.querySelector('[data-rate]').textContent = `${(samples.length / elapsed).toFixed(1)} ${database === 'postgres' ? 'TPS' : 'ops/s'}`;
  const count = document.createElement('span'); count.className = 'samples'; count.textContent = `${samples.length} completed · ${failures} errors`;
  row.querySelector('[data-rate]').append(count);
  row.querySelector('[data-latency]').textContent = `${ms(percentile(.5))} / ${ms(percentile(.95))}`;
  const databaseMean = mean(samples.map(sample => sample.database));
  row.querySelector('[data-db]').textContent = ms(databaseMean);
  row.querySelector('[data-overhead]').textContent = ms(Math.max(0, mean(latencies) - databaseMean));
  row.classList.remove('running');
}
async function run() {
  if (running || !button || !status || !select || rows.length !== 4) return;
  running = true; button.disabled = true; select.disabled = true;
  const concurrency = Number(select.value);
  if (![1, 4, 8].includes(concurrency)) return;
  let failed = false;
  try {
    for (const row of rows) {
      for (const cell of row.querySelectorAll('[data-rate], [data-latency], [data-db], [data-overhead]')) cell.textContent = '—';
      status.textContent = `Measuring ${row.querySelector('.route').textContent} · ${concurrency} concurrent ${concurrency === 1 ? 'request' : 'requests'}`;
      try { await measure(row, concurrency); }
      catch (error) { row.querySelector('[data-rate]').textContent = error.message; failed = true; }
      finally { row.classList.remove('running'); }
      if (document.hidden) break;
    }
    status.textContent = document.hidden ? 'Paused · Keep this tab visible and run again' : `${failed ? 'Finished with errors' : 'Measured'} at ${new Date().toLocaleTimeString()} · ${concurrency} concurrent ${concurrency === 1 ? 'request' : 'requests'}`;
  } finally { running = false; button.disabled = false; select.disabled = false; }
}
button?.addEventListener('click', run);
// The live demo opens with actual measurements, and visitors can rerun at a
// different concurrency. A hidden tab never silently starts a load test.
if (!document.hidden) run();
