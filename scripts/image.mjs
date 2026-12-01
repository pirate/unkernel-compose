import { mkdir, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fetchDistro } from 'unkernel';

await mkdir('build/distro', { recursive: true });
const distro = process.env.UNKERNEL_DISTRO || await fetchDistro('debian');
await copyFile(distro, 'build/distro/debian.erofs');
const result = spawnSync('docker', ['buildx', 'build', '--platform', 'linux/arm64',
  '-f', 'guest/Dockerfile', '--build-context', `distro=${resolve('build/distro')}`,
  '--output', 'type=local,dest=build/image', '.'], { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
