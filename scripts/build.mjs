import { cp, mkdir, readFile, writeFile, stat, copyFile, rm, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';

const image = 'build/image/docker.erofs';
const hash = createHash('sha256');
for await (const chunk of createReadStream(image)) hash.update(chunk);
const digest = hash.digest('hex');
await rm('dist', { recursive: true, force: true });
await mkdir('dist/vendor', { recursive: true });
await cp('public', 'dist', { recursive: true });
await copyFile('examples/docker-compose.yml', 'dist/compose.yaml');
const files = {};
for (const file of await readdir('examples', { recursive: true })) {
  if ((await stat(`examples/${file}`)).isFile() && file !== 'docker-compose.yml') files[file] = await readFile(`examples/${file}`, 'utf8');
}
await writeFile('dist/examples.json', JSON.stringify(files));
await cp('node_modules/unkernel/dist', 'dist/vendor/unkernel', { recursive: true });
for (const [source, target] of [
  ['@xterm/xterm/lib/xterm.mjs', 'xterm.mjs'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.mjs', 'addon-fit.mjs'],
  ['unkernel/LICENSE', 'unkernel.LICENSE'], ['unkernel/LICENSE-MIT', 'unkernel-sdk.LICENSE'],
  ['@xterm/xterm/LICENSE', 'xterm.LICENSE'], ['@xterm/addon-fit/LICENSE', 'addon-fit.LICENSE'],
]) await copyFile(`node_modules/${source}`, `dist/vendor/${target}`);
// Bounded, immutable parts avoid cold CDN failures on large range responses.
// The guest sees the original EROFS byte offsets and downloads only its reads.
const size = (await stat(image)).size, partSize = 16 * 1024 ** 2;
for (let offset = 0; offset < size; offset += partSize) {
  await writeFile(`dist/docker-${digest}.erofs.${offset / partSize}`,
    createReadStream(image, { start: offset, end: Math.min(offset + partSize, size) - 1 }));
}
await writeFile('dist/image.json', JSON.stringify({ size, partSize, sha256: digest }));
await writeFile('dist/.nojekyll', '');
console.log(`Built dist: ${(size / 1024 ** 2).toFixed(1)} MiB streamed image`);
