#!/bin/sh
# Generate a Debian runtime variant where the Wolfi registry is unavailable.
# Use the same non-root UID, build stage, Node version and healthcheck.
# Run from the repository root. The resulting Dockerfile targets runner-base only.
set -eu
grep -q '^FROM runtime-os AS runner-base$' Dockerfile
# The small-server profile reserves half of a 1152 MiB cgroup for native
# allocations, request buffers, young generation and the parent process.
grep -q '^ENV OMNIROUTE_MEMORY_MB=1024$' Dockerfile
sed -e '/^ENV OMNIROUTE_MEMORY_MB=1024$/c\
ENV OMNIROUTE_MEMORY_MB=576\
ENV MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072' \
    -e '/^FROM cgr.dev/,/^FROM runtime-os AS runner-base/c\
FROM base AS runner-base' \
    -e 's|org.opencontainers.image.source="https://github.com/cheaper-inference/OmniRoute"|org.opencontainers.image.source="https://github.com/korsun009/OmniRoute"|' \
    -e '/^FROM runner-base AS runner-web/,$d' Dockerfile
