// Adapted from the attached OPFS file manager's FileSystemItem / directory /
// preview flow. The transport reads mounted Linux volumes so live database
// files retain the kernel's filesystem semantics on the OPFS-backed disk.
export function mountFileViewer(client, root) {
  let location = {}, labels = [], entries = [], selected, generation = 0;
  const $ = selector => root.querySelector(selector);
  const size = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  function status(text) { $('[data-file-status]').textContent = text; }
  function breadcrumbs() {
    const crumb = (label, depth) => {
      const button = document.createElement('button'); button.className = 'quiet'; button.textContent = label;
      button.onclick = () => {
        labels = labels.slice(0, depth);
        location = depth === 0 ? {} : depth === 1 ? { container: location.container } : { container: location.container, mount: location.mount, path: (location.path || []).slice(0, depth - 2) };
        load();
      };
      return button;
    };
    $('[data-file-path]').replaceChildren(crumb('data', 0), ...labels.flatMap((label, i) => [document.createTextNode('/'), crumb(label, i + 1)]));
  }
  function render() {
    const query = $('[data-file-search]').value.toLowerCase();
    const rows = entries.filter(item => item.name.toLowerCase().includes(query)).sort((a, b) => (b.kind === 'directory') - (a.kind === 'directory') || a.name.localeCompare(b.name));
    $('[data-file-list]').replaceChildren(...rows.map(item => {
      const row = document.createElement('button'); row.className = 'file-row';
      const icon = document.createElement('span'); icon.textContent = item.kind === 'directory' ? '▸' : item.kind === 'symlink' ? '↗' : '▤'; icon.className = 'file-icon';
      const name = document.createElement('span'); name.className = 'file-name'; name.textContent = item.name;
      const bytes = document.createElement('span'); bytes.className = 'file-size'; bytes.textContent = item.kind === 'directory' ? 'Folder' : size(item.size);
      const modified = document.createElement('span'); modified.className = 'file-modified'; modified.textContent = item.lastModified ? new Date(item.lastModified).toLocaleString() : '';
      row.append(icon, name, bytes, modified);
      row.onclick = () => {
        if (item.kind === 'directory') {
          if (item.container) location = { container: item.container };
          else if (item.mount) location = { ...location, mount: item.mount, path: [] };
          else location = { ...location, path: item.path };
          labels.push(item.name); load();
        } else preview(item);
      };
      return row;
    }));
  }
  async function load() {
    const id = ++generation; selected = undefined; $('[data-file-preview]').hidden = true;
    breadcrumbs(); status('Loading files…');
    try {
      const result = await client.call('files', location);
      if (id !== generation) return;
      entries = result.items; render();
      status(`${entries.length}${result.truncated ? '+' : ''} ${entries.length === 1 ? 'item' : 'items'}${result.source ? ` · ${result.source}` : ''}`);
    } catch (error) { if (id === generation) status(error.message); }
  }
  async function preview(item) {
    const id = ++generation; selected = item;
    $('[data-file-preview]').hidden = false;
    $('[data-file-title]').textContent = item.name;
    $('[data-file-content]').textContent = 'Loading…';
    try {
      const result = await client.call('files', { ...location, path: item.path, action: 'preview' });
      if (id !== generation) return;
      const bytes = Uint8Array.from(atob(result.data), char => char.charCodeAt(0));
      // Database pages and WAL files are useful to browse but are binary.
      // Never render container-supplied HTML or SVG as active browser content.
      const binary = bytes.subarray(0, 8192).some(byte => byte === 0);
      $('[data-file-content]').textContent = binary ? [...bytes.subarray(0, 512)].map((byte, i) => `${i && i % 16 === 0 ? '\n' : ''}${byte.toString(16).padStart(2, '0')} `).join('') : new TextDecoder().decode(bytes);
      status(`${size(result.size)}${result.truncated ? ' · Previewing first 256 KiB' : ''}${binary ? ' · Hex preview' : ''}`);
    } catch (error) { $('[data-file-content]').textContent = error.message; }
  }
  $('[data-file-download]').onclick = async () => {
    if (!selected) return;
    try {
      const result = await client.call('files', { ...location, path: selected.path, action: 'download' });
      const bytes = Uint8Array.from(atob(result.data), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      const link = document.createElement('a'); link.href = url; link.download = result.name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) { status(error.message); }
  };
  $('[data-file-close]').onclick = () => { generation++; $('[data-file-preview]').hidden = true; };
  $('[data-file-refresh]').onclick = load;
  $('[data-file-search]').oninput = render;
  let running = false;
  client.addEventListener('state', ({ data }) => {
    const ready = data.status === 'Running';
    $('[data-file-refresh]').disabled = !ready;
    if (ready && !running) load();
    if (!ready) status('Start the VM to browse its volumes');
    running = ready;
  });
  breadcrumbs();
}
