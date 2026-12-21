#!/bin/bash
# Incremental linux/amd64 build. Verify the .2 release archive before loading it.
# Reapply the API manager fix to its pinned Next build, then reuse the same
# runtime settings as a full build. No credentials or application data needed.
set -euo pipefail
root=$PWD
base=korsyn/omniroute:3.8.56-korsyn.2
test "$(docker image inspect -f '{{.Id}}' "$base")" = sha256:f64ab2fa17732300b4c69b9eadd41ed76d22f6a42d23f58d0fbf873bb16a2897
d=$(mktemp -d)
cd "$d"
c=$(docker create korsyn/omniroute:3.8.56-korsyn.2)
trap 'docker rm "$c" >/dev/null; rm -rf -- "$d"' EXIT
docker cp "$c":/app/.build/next/server/app/'(dashboard)'/dashboard/api-manager ./manifests
docker cp "$c":'/app/.build/next/static/chunks/app/(dashboard)/dashboard/api-manager/page-14a93c4af8f7d09e.js' ./chunk.js
python3 - <<'PY'
from pathlib import Path
import hashlib
root=Path('/app/.build/next')
chunk=Path('/app/.build/next/static/chunks/app/(dashboard)/dashboard/api-manager/page-14a93c4af8f7d09e.js')
s=Path('chunk.js').read_text()
def sub(a,b,n=1):
 global s
 assert s.count(a)==n,a
 s=s.replace(a,b)
sub('Y(e),await tu()','Y(e)')
sub('(Y(l.key),await tu())','Y(l.key)')
sub('()=>Y(null)','()=>{Y(null);void tu()}',2)
for prefix,style in [('','gap-8'),('ref:$,','gap-4')]:
 a=prefix+'className:"flex flex-col '+style+'",children:['
 if not prefix:a+='Z&&'
 sub(a,'translate:"no",'+a.replace('flex flex-col','notranslate flex flex-col'))
a='onClose:()=>{Y(null);void tu()},children:(0,a.jsxs)("div",{className:"flex flex-col gap-4"'
sub(a,a.replace('className:"flex','translate:"no",className:"notranslate flex'))
sub('value:X||"",readOnly:!0','value:X||"",readOnly:!0,autoComplete:"off",spellCheck:!1,translate:"no"')
sub('onClick:tv,fullWidth:!0,disabled:!tr.valid||eQ||eZ||e1,loading:el,children:S("createKey")','onClick:tv,fullWidth:!0,disabled:el||!tr.valid||eQ||eZ||e1,"aria-busy":el,children:(0,a.jsx)("span",{children:S("createKey")})')
dest=Path('layer')
new='page-'+hashlib.sha256(s.encode()).hexdigest()[:16]+'.js'
def emit(path,data):
 target=dest/path.relative_to(root)
 target.parent.mkdir(parents=True,exist_ok=True)
 target.write_text(data)
emit(chunk.with_name(new),s)
count=0
for f in Path('manifests').rglob('page_client-reference-manifest.js'):
 data=f.read_text()
 if chunk.name in data:
  emit(root/'server/app/(dashboard)/dashboard/api-manager'/f.relative_to('manifests'),data.replace(chunk.name,new))
  count+=1
assert count==3
print(new)
PY
cd layer
cat >Dockerfile <<'EOF'
FROM korsyn/omniroute:3.8.56-korsyn.2
COPY --chown=node:node static /app/.build/next/static
COPY --chown=node:node server /app/.build/next/server
EOF
docker cp "$c":/app/package.json ./package.json
docker cp "$c":/app/open-sse/package.json ./sse.json
for file in package.json sse.json; do
  sed -i 's/3\.8\.56-korsyn\.2"/3.8.56-korsyn.3"/g' "$file"
done
grep -q '3.8.56-korsyn.3' package.json
cat >>Dockerfile <<'EOF'
COPY --chown=node:node package.json /app/package.json
COPY --chown=node:node sse.json /app/open-sse/package.json
LABEL org.opencontainers.image.version="3.8.56-korsyn.3"
EOF
(cd "$root" && sh scripts/build/fork-container.sh) |
  grep -E '^ENV (OMNIROUTE_MEMORY_MB=|MALLOC_ARENA_MAX=|NODE_OPTIONS=.*OMNIROUTE_MEMORY_MB)' >>Dockerfile
docker build --network none --pull=false --provenance=false -t korsyn/omniroute:3.8.56-korsyn.3 .
