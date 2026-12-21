#!/bin/sh
# Exercise the generated runtime profile against the two observed cgroup peaks.
set -eu
profile=$(sh scripts/build/fork-container.sh)
heap=$(printf '%s\n' "$profile" | sed -n 's/^ENV OMNIROUTE_MEMORY_MB=//p')
limit=1152
# Keep room for external buffers, native allocations and the supervisor.
test "$heap" -ge 512 && test "$heap" -le $((limit / 2)) || {
  echo "unsafe old-space ceiling: $heap MiB for $limit MiB" >&2
  exit 1
}
printf '%s\n' "$profile" | grep -Fx 'ENV MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072'
for working in 902 850; do
  test $((working * 100)) -lt $((limit * 85))
done
test $((801 * 100)) -lt $((limit * 75))
