import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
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
  await sh('nproc; cat /sys/fs/cgroup/cgroup.controllers; cat /run/kw-base; docker info; docker compose version');
  await sh('docker run --rm alpine:3.22 uname -a');
  await sh('docker run --rm --cpuset-cpus=0 alpine:3.22 grep Cpus_allowed_list /proc/self/status');
} finally { vm.stop(); base.close(); }
