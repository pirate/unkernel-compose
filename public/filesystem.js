// Browse through Linux, which owns the mounted ext4 filesystem. Reading its
// OPFS block files directly while PostgreSQL is running would bypass Linux's
// page cache and journal. Docker inspect supplies the real volume locations.
export function createFilesystem(vm) {
  async function exec(file, args) {
    const result = await vm.exec(file, args, { user: 'root', timeout: 30000, maxBuffer: 48 * 1024 ** 2 });
    if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || 'Could not read files');
    return result.stdout;
  }
  return async ({ container, mount, path = [], action = 'list' } = {}) => {
    if (!Array.isArray(path) || path.length > 100 || path.some(part => typeof part !== 'string' || !part || /[/\0]/.test(part) || ['.', '..'].includes(part))) throw new Error('Invalid file path');
    if (!['list', 'preview', 'download'].includes(action)) throw new Error('Invalid file operation');
    if (!container) {
      const rows = await exec('/usr/bin/docker', ['ps', '-a', '--format', '{{json .}}']);
      return { items: rows.trim().split('\n').filter(Boolean).map(row => {
        const value = JSON.parse(row);
        return { name: value.Names, kind: 'directory', container: value.ID, path: [] };
      }) };
    }
    if (!/^[a-f0-9]{12,64}$/.test(container)) throw new Error('Invalid container');
    const [info] = JSON.parse(await exec('/usr/bin/docker', ['inspect', container]));
    const mounts = info.Mounts.filter(item => ['volume', 'bind'].includes(item.Type));
    if (!mount) return { items: mounts.map(item => ({ name: item.Name || item.Destination, kind: 'directory', mount: item.Destination, source: item.Source, path: [] })) };
    const selected = mounts.find(item => item.Destination === mount);
    if (!selected) throw new Error('This container no longer has that mount');
    const source = (await exec('/usr/bin/realpath', ['-e', '--', selected.Source])).trimEnd();
    const target = (await exec('/usr/bin/realpath', ['-e', '--', `${source}/${path.join('/')}`])).trimEnd();
    // A volume may contain symlinks into other guest paths. Keep the file
    // browser within the selected mount, including when downloading a file.
    if (target !== source && !target.startsWith(`${source}/`)) throw new Error('The link points outside this mount');
    if (action === 'list') {
      const result = await exec('/bin/sh', ['-c', 'find "$1" -mindepth 1 -maxdepth 1 -printf "%f\\0%y\\0%s\\0%T@\\0" | head -z -n 4004', 'files', target]);
      const fields = result.split('\0'), items = [];
      for (let i = 0; i + 3 < fields.length; i += 4) items.push({ name: fields[i], kind: fields[i + 1] === 'd' ? 'directory' : fields[i + 1] === 'l' ? 'symlink' : 'file', size: Number(fields[i + 2]), lastModified: Number(fields[i + 3]) * 1000, path: [...path, fields[i]] });
      return { items: items.slice(0, 1000), truncated: items.length > 1000, source: target };
    }
    const size = Number((await exec('/usr/bin/stat', ['-Lc', '%s', '--', target])).trim());
    if (action === 'download' && size > 32 * 1024 ** 2) throw new Error('Download files up to 32 MiB');
    const limit = action === 'preview' ? 256 * 1024 : size;
    const data = await exec('/bin/sh', ['-c', 'head -c "$2" -- "$1" | base64 -w0', 'files', target, String(limit)]);
    return { data, size, truncated: size > limit, name: path.at(-1) };
  };
}
