export async function startDocker(vm, output = () => {}) {
  const config = await vm.exec('/bin/cat', ['/etc/docker/daemon.json'], { user: 'root' });
  if (config.exitCode === 0) {
    const daemon = JSON.parse(config.stdout);
    // Existing browser disks can predate the image's mirror configuration.
    // Use the official public mirror to avoid stale Docker Hub auth tokens
    // cached by an HTTP relay; keep an explicitly configured mirror intact.
    if (!Object.hasOwn(daemon, 'registry-mirrors')) {
      daemon['registry-mirrors'] = ['https://mirror.gcr.io'];
      const written = await vm.exec('/usr/bin/tee', ['/etc/docker/daemon.json'], { user: 'root', input: JSON.stringify(daemon) });
      if (written.exitCode !== 0) throw new Error(written.stderr);
    }
  }
  // The service script forks dockerd before its executable is paged in. A
  // streamed image makes the upstream wrapper's immediate pgrep race that
  // first disk read. Wait for the API instead of killing the booting daemon.
  const started = await vm.exec('/usr/local/bin/docker', ['info'], { user: 'root', timeout: 120000 });
  if (started.exitCode === 0) { output(started.stdout); return; }
  for (let attempt = 0; attempt < 120; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const info = await vm.exec('/usr/bin/docker', ['info'], { user: 'root' });
    if (info.exitCode === 0) { output(info.stdout); return; }
  }
  const logs = await vm.exec('/bin/sh', ['-c', 'tail -80 /var/log/docker.log; dmesg | tail -15'], { user: 'root' });
  throw new Error(`Docker did not start: ${started.stderr}\n${logs.stdout}\n${logs.stderr}`);
}
