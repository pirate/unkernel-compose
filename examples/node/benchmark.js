export function mountBenchmark({ proxyBase, prepare, auto = true, available = true } = {}) {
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
    const base = proxyBase ?? proxy?.[1];
    return base ? `${base}proxy/${port}/benchmark/${database}/` : `${location.protocol}//${location.hostname}:${port}/benchmark/${database}/`;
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
    if (!available || running || !button || !status || !select || rows.length !== 4) return;
    const concurrency = Number(select.value);
    if (![1, 4, 8].includes(concurrency)) return;
    running = true; button.disabled = true; select.disabled = true;
    let failed = false;
    try {
      if (prepare) {
        status.textContent = 'Connecting to Node and Django…';
        await prepare();
      }
      for (const row of rows) {
        for (const cell of row.querySelectorAll('[data-rate], [data-latency], [data-db], [data-overhead]')) cell.textContent = '—';
        status.textContent = `Measuring ${row.querySelector('.route').textContent} · ${concurrency} concurrent ${concurrency === 1 ? 'request' : 'requests'}`;
        try { await measure(row, concurrency); }
        catch (error) { row.querySelector('[data-rate]').textContent = error.message; failed = true; }
        finally { row.classList.remove('running'); }
        if (document.hidden) break;
      }
      status.textContent = document.hidden ? 'Paused · Keep this tab visible and run again' : `${failed ? 'Finished with errors' : 'Measured'} at ${new Date().toLocaleTimeString()} · ${concurrency} concurrent ${concurrency === 1 ? 'request' : 'requests'}`;
    } catch (error) { status.textContent = error.message; }
    finally { running = false; button.disabled = !available; select.disabled = false; }
  }
  button?.addEventListener('click', run);
  // The dashboard shares the existing measurement code and HTTP proxy, so its
  // timings include the same browser-to-VM trip as the standalone frontend.
  function setAvailable(value) {
    if (value === available) return;
    available = value;
    button.disabled = running || !available;
    if (!running) status.textContent = available ? 'Ready to measure' : 'Start VM, then Compose up to measure the example stack.';
    if (available && auto && !document.hidden) run();
  }
  button.disabled = !available;
  if (available && auto && !document.hidden) run();
  return { setAvailable };
}
// Dashboard controls are enabled after its shared VM connection initializes.
// The standalone container frontend is already connected when it loads.
if (document.querySelector('#run-benchmark')?.disabled === false) mountBenchmark();
