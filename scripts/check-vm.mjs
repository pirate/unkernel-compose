import { startDocker } from '../public/docker.js';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFile, readdir, stat } from 'node:fs/promises';
import { BaseDisk, FileBase, CowDisk, SparseBase, decodeKwsparse, bundledBoot, loadKernelModule, createKernel, wispBackend } from 'unkernel';

const kernel = await loadKernelModule(await readFile(new URL('../node_modules/unkernel/dist/unkernel.wasm', import.meta.url)), { smp: true });
const template = decodeKwsparse(gunzipSync(bundledBoot(kernel).datadisk));
const data = new CowDisk(new SparseBase(8 * 1024 ** 3, template.map()));
const base = new FileBase('build/image/docker.erofs');
const vm = await createKernel({ kernel, cpus: 4, memoryMiB: 1536,
  distro: new BaseDisk(base), disks: [data], net: wispBackend('wss://tlsnotary.archivebox.io/wisp/') });
vm.onOutput(bytes => process.stdout.write(bytes));
async function sh(command) {
  console.log('\n$', command);
  const result = await vm.exec('/bin/bash', ['-lc', command], { user: 'root', timeout: 240000 });
  console.log(result.stdout, result.stderr);
  assert.equal(result.exitCode, 0, command);
  return result.stdout;
}
try {
  console.log('CPUs:', vm.stats().cpus);
  assert.equal(vm.stats().cpus, 4);
  await startDocker(vm, console.log);
  await sh('nproc; cat /sys/fs/cgroup/cgroup.controllers; docker compose version');
  await sh('docker run --rm alpine:3.22 uname -a');
  await sh('docker run --rm --cpuset-cpus=0 alpine:3.22 grep Cpus_allowed_list /proc/self/status');
  // Exercise the same ordinary Compose project visitors load, including real
  // registry pulls, service DNS, health checks, bind mounts and named volumes.
  for (const path of await readdir('examples', { recursive: true })) {
    if (!(await stat(`examples/${path}`)).isFile()) continue;
    const target = `/root/compose/${path}`;
    await sh(`mkdir -p '${target.slice(0, target.lastIndexOf('/'))}'`);
    const result = await vm.exec('/usr/bin/tee', [target], { user: 'root', input: await readFile(`examples/${path}`) });
    assert.equal(result.exitCode, 0);
  }
  await sh('cd /root/compose && docker compose up -d');
  let first;
  const deadline = Date.now() + 600000;
  while (Date.now() < deadline) {
    try {
      const response = await vm.fetch('http://127.0.0.1:3000/api/', { signal: AbortSignal.timeout(20000) });
      if (response.ok) { first = await response.json(); break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  if (!first) await sh('cd /root/compose && docker compose logs --tail 60');
  assert.ok(first, 'Node frontend must reach Django, PostgreSQL and Redis');
  const second = await (await vm.fetch('http://127.0.0.1:3000/api/')).json();
  assert.match(second.postgres, /PostgreSQL 17/);
  assert.match(second.redis, /^7\./);
  assert.equal(second.visits, first.visits + 1);
  assert.equal(second.requests, first.requests + 1);
  console.log('Full stack:', second);
  await sh('cd /root/compose && docker compose down && docker compose up -d');
  let persisted;
  for (let attempt = 0; attempt < 60; attempt++) {
    try { const response = await vm.fetch('http://127.0.0.1:3000/api/'); if (response.ok) { persisted = await response.json(); break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!persisted) await sh('cd /root/compose && docker compose logs --tail 60');
  assert.ok(persisted, 'Recreated stack must become ready');
  assert.ok(persisted.visits > second.visits, 'PostgreSQL volume survives Compose down/up');
  assert.ok(persisted.requests > second.requests, 'Redis AOF survives Compose down/up');
} finally { vm.stop(); base.close(); }
