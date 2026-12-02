import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, rm, cp, access, symlink } from 'node:fs/promises';
import { resolve } from 'node:path';

const run = promisify(execFile);
const revision = '3ef745b6d1bbe3c0af1f96cb0ed5591bf7ea2d56';
const archiveHash = '64487a107564a8cd9c9ce4756fade0818bb9fe23595d18c56bd365401ff26e7c';
const source = resolve('build/unkernel');
const sdk = resolve('node_modules/unkernel/dist');
const patch = resolve('patches/unkernel-http.patch');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stamp = hash(Buffer.concat([await readFile(patch), await readFile('package-lock.json'), await readFile(import.meta.filename)]));
const marker = resolve(sdk, '.compose-patch');
try {
  if (await readFile(marker, 'utf8') === stamp) {
    await access(resolve(source, 'test/http.test.ts'));
    process.exit(0);
  }
} catch {}

// Rebuild the matching upstream SDK with the reviewable source patch. Keep
// its released kernel and guest assets: an HTTP optimization must not silently
// replace Linux, the emulator, or the persistent disk's format.
await mkdir('build', { recursive: true });
const archive = resolve('build/unkernel-source.tar.gz');
let bytes;
try { bytes = await readFile(archive); } catch {}
if (!bytes || hash(bytes) !== archiveHash) {
  const response = await fetch(`https://codeload.github.com/pithings/unkernel/tar.gz/${revision}`, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Unkernel source: HTTP ${response.status}`);
  bytes = new Uint8Array(await response.arrayBuffer());
  if (hash(bytes) !== archiveHash) throw new Error('Unkernel source checksum mismatch');
  await writeFile(archive, bytes);
}
await rm(source, { recursive: true, force: true });
await mkdir(source, { recursive: true });
await run('tar', ['xzf', archive, '--strip-components=1', '-C', source]);
// git apply can silently skip paths when this extracted tree is below the
// enclosing checkout. patch resolves every file against this source directory.
await run('patch', ['-p1', '--batch', '--forward', '--dry-run', '-i', patch], { cwd: source });
await run('patch', ['-p1', '--batch', '--forward', '-i', patch], { cwd: source });
await symlink(resolve('node_modules'), resolve(source, 'node_modules'), 'dir');
await run(process.execPath, [resolve('node_modules/obuild/dist/cli.mjs')], {
  cwd: source,
  env: { ...process.env, UNKERNEL_BUNDLE: resolve(sdk, 'unkernel.wasm'), UNKERNEL_GL: sdk, UNKERNEL_VK: resolve(sdk, 'kwvk-naga.wasm') },
  maxBuffer: 8 * 1024 ** 2,
});
await cp(resolve(source, 'dist'), sdk, { recursive: true });
await writeFile(marker, stamp);
console.log(`Built Unkernel ${revision.slice(0, 7)} with HTTP connection reuse`);
