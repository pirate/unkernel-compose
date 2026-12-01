# 🐳 unkernel-compose

**Your backend is a browser tab.**

Run Docker containers and `docker-compose.yml` stacks in a real Linux VM inside your browser. Open another tab and connect to the same PostgreSQL, Redis, Django, and Node processes.

**[Try it live](https://pirate.github.io/unkernel-compose/)** · [Example stack](examples/docker-compose.yml) · [Unkernel](https://github.com/pithings/unkernel)

![Four containers sharing a four-CPU browser VM](public/screenshots/containers.jpg)

## Why this is exciting

Browser backends have usually meant assembling browser-specific pieces: PGlite for PostgreSQL, sqlite-wasm for SQL, IndexedDB or OPFS for storage, and custom glue for workers, networking, and sharing state between tabs. Those tools make useful applications possible, but bringing an existing backend over still means adapting it to the browser.

[Unkernel](https://github.com/pithings/unkernel) changes the starting point. It compiles a real Linux kernel to WebAssembly and runs unmodified arm64 Linux programs. You get Linux processes, filesystems, sockets, namespaces, and containers—and the software that already uses them.

That means an ordinary Compose stack can become a browser application. PostgreSQL keeps being a database server. Redis keeps being Redis. Django uses its normal database driver. Node talks to Django over the same Docker network. A networking relay gives the VM internet access for image pulls and outbound connections; the programs execute on your device.

**One kernel, many containers, many tabs.** The containers share one VM's CPUs, memory, network, and disk. Opening a second frontend or terminal connects to that machine instead of starting another copy of the backend.

## 🚀 Try the full stack

1. Open **[unkernel-compose](https://pirate.github.io/unkernel-compose/)** in a current Chromium browser with WebAssembly JSPI support.
2. Click **Start VM**, then **Compose up**.
3. Open **:3000** on the Node container to view the frontend in another tab.
4. Click **Make another request**. Django stores a visit in PostgreSQL and increments Redis's counter.
5. Use the benchmark at the top of the main page to compare **Browser ↔ Node/Django ↔ PostgreSQL/Redis**. Each path reports throughput, p50/p95 browser latency, database time, and HTTP/runtime overhead.

The included [Compose project](examples/) runs four ordinary images:

| Service | Image | Role |
| --- | --- | --- |
| PostgreSQL | `postgres:17-alpine` | Persistent database and Django sessions |
| Redis | `redis:7-alpine` | Shared request counter with AOF persistence |
| Django | `python:3.13-slim` | Django + Gunicorn + psycopg + redis-py |
| Node | `node:22-alpine` | Frontend and HTTP requests to Django |

The first run pulls images and installs the Python and Node dependencies. Images, installed packages, and named volumes remain on the browser's OPFS-backed disk for later runs. **Down** removes the stack's containers and network while retaining its volumes.

The benchmark performs committed PostgreSQL row updates and Redis `INCR` commands, with warm connections and selectable concurrency. It measures each path for five seconds and divides completed requests by elapsed time, including the final in-flight requests. Django requests go directly to port 8000. PostgreSQL keeps its normal `fsync` and synchronous commit settings; Redis uses AOF persistence.

![Node and Django frontend connected to PostgreSQL and Redis](public/screenshots/frontend.jpg)

The embedded **Files** viewer opens each container's mounted volumes under `data / <container> / <volume>`. Browse directories, filter filenames, preview text or binary files, and download individual files. The viewer reads through Linux so it sees the same filesystem as the running application.

![Browsing the live PostgreSQL volume](public/screenshots/files.jpg)

You can also run the same project with Docker on your computer:

```bash
cd examples
docker compose up -d
# Open http://localhost:3000
```

## Bring your own stack

Paste or open a Compose YAML file, choose a project name, and click **Compose up**. Pull images, inspect logs, restart containers, or use the shared Linux terminal:

```bash
docker run -d --name nginx -p 8080:80 nginx:alpine
docker ps
docker logs nginx

cd /root/compose/compose
docker compose exec postgres psql -U compose
docker compose exec redis redis-cli
```

Projects live under `/root/compose/<project>`. Use the terminal to clone a repository, create `.env` files, or add files for bind mounts. Container port links open HTTP applications in their own tabs. Other app tabs can also use [the JavaScript client](public/client.js) to send requests through the shared runtime:

```js
import { ComposeClient } from './client.js';

const client = new ComposeClient();
const response = await client.call('fetch', {
  port: 3000,
  path: '/api/',
});
console.log(JSON.parse(new TextDecoder().decode(response.body)));
```

## 🐧 How it runs

```mermaid
flowchart TD
    A[Compose tab] --> C[SharedWorker coordinator]
    B[Frontend tab] --> C
    T[Another tab] --> C
    C --> W[Dedicated worker in elected tab]
    W --> K[Unkernel Linux VM · 4 CPUs]
    K --> P[PostgreSQL]
    K --> R[Redis]
    K --> D[Django]
    K --> N[Node]
    K --> V[ext4 disk · OPFS]
    K --> X[Wisp networking relay]
    X --> I[Internet]
```

- **Streamed boot:** a roughly 120 MiB Debian image includes Docker, Compose, and Unkernel's `crun` integration. HTTP range reads fetch filesystem blocks as Linux needs them.
- **One VM:** a named SharedWorker coordinates tabs and serializes their requests. A Web Lock protects the writable disk from simultaneous VM owners.
- **Multiple CPUs:** the elected tab owns a dedicated worker, which can start Unkernel's CPU workers with shared WebAssembly memory. Chromium's SharedWorker cannot do that itself.
- **Tab recovery:** closing the owner elects another connected tab and boots the persistent disk again. Containers with restart policies return after that restart. Keep any dashboard or application tab open to keep the runtime available; closing all tabs stops execution.
- **Persistent storage:** Docker's image layers, project files, and volumes live on an 8 GiB sparse ext4 disk backed by Unkernel's OPFS storage. Linux handles permissions, locks, atomic renames, and database journal writes. Existing IndexedDB disks migrate using Unkernel's migration API, retaining their contents. Browser storage allocation grows with actual writes.
- **Container networking:** Docker provides bridge networks, service DNS, and published ports inside Linux. A service worker forwards browser HTTP requests through the coordinator to the guest.
- **Internet access:** Wisp transports outbound guest connections over WebSocket. The default ArchiveBox relay and its CA are configured in the image; the Network control accepts another Wisp endpoint. Docker uses Google's public registry mirror for common Docker Hub images.

The guest runs arm64 images. Four virtual CPUs share the device's real CPU time; for explicit one-core affinity use Compose `cpuset: "0"` (then `"1"`, `"2"`, `"3"` on other services). The bundled kernel supports CPU affinity but lacks Docker's CFS quota controls such as `cpus: 1`. Application tabs render server-generated HTML in a sandbox that blocks container-supplied scripts; the bundled demo runs a host-owned benchmark module. The port preview forwards HTTP; JavaScript frontends can use the client API above, while raw TCP stays accessible to other containers inside Linux.

## Build and run

Requires Node.js 24+ and Docker with arm64 builds enabled.

```bash
npm ci
npm run build:image
npm run build
npm run dev
```

Open the URL printed by the development server. It serves the cross-origin isolation headers needed for shared CPU memory. The GitHub Pages deployment supplies those headers through a service worker.

```bash
npm test
```

The integration check boots the actual four-CPU Unkernel VM, pulls images through Wisp, starts the example Compose stack, exercises all four database paths, browses PostgreSQL's mounted files, and recreates the stack to check volume persistence.

## Credits

[Unkernel](https://github.com/pithings/unkernel) makes this possible. [kubewasm](https://github.com/k5njm/kubewasm) inspired the browser orchestration, and [abxpkg](https://abxpkg.archivebox.io/) supplied the streamed Linux embed pattern.

The application is [MIT licensed](LICENSE). Unkernel's kernel is GPL-2.0 and its JavaScript SDK is MIT; redistributed dependency licenses are included in the built site's `vendor/` directory. The guest contains Debian packages under their respective licenses.
