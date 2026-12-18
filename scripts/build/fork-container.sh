#!/bin/sh
# Generate a Debian runtime variant where the Wolfi registry is unavailable.
# Use the same non-root UID, build stage, Node version and healthcheck.
# Run from the repository root. The resulting Dockerfile targets runner-base only.
set -eu
grep -q '^FROM runtime-os AS runner-base$' Dockerfile
sed -e '/^FROM cgr.dev/,/^FROM runtime-os AS runner-base/c\
FROM base AS runner-base' \
    -e 's|org.opencontainers.image.source="https://github.com/cheaper-inference/OmniRoute"|org.opencontainers.image.source="https://github.com/korsun009/OmniRoute"|' \
    -e '/^FROM runner-base AS runner-web/,$d' Dockerfile
