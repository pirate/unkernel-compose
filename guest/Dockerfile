FROM debian:trixie-slim AS tools
RUN apt-get update && apt-get install -y --no-install-recommends erofs-utils ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=distro /debian.erofs /tmp/debian.erofs
RUN fsck.erofs --extract=/rootfs /tmp/debian.erofs

FROM scratch AS guest
COPY --from=tools /rootfs/ /
COPY guest/archivebox-proxy-ca.crt /usr/local/share/ca-certificates/archivebox-proxy.crt
COPY guest/daemon.json /etc/docker/daemon.json
ENV DEBIAN_FRONTEND=noninteractive
# Use upstream's Docker/crun wrapper: it accounts for Unkernel's cgroup
# support and puts overlay2 on the data disk rather than nesting overlays.
RUN update-ca-certificates && apt-get update && apt-get install -y --no-install-recommends \
    docker.io docker-cli docker-compose crun curl ca-certificates \
    && apt-get clean && rm -rf /var/lib/apt/lists/* \
    && update-rc.d docker disable

FROM tools AS image
RUN rm -rf /rootfs
COPY --from=guest / /rootfs/
# Match upstream's EROFS compression; LZ4 needs vmalloc support absent here.
RUN mkdir -p /output && mkfs.erofs --quiet -zzstd,6 -C131072 -Efragments -L kwroot /output/docker.erofs /rootfs
FROM scratch AS export
COPY --from=image /output/ /
