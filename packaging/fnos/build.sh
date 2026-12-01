#!/usr/bin/env bash
set -euo pipefail
umask 022

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
output=${1:-"$here/dist"}
docker=${DOCKER:-docker}
fnpack=${FNPACK:-fnpack}
affine_version=2026.11.30-canary.907
affine_image=ghcr.io/toeverything/affine@sha256:5c7a3adb8dc9e7cc3bd2b2f7516abb5cb243b7bf32b1d68bdeef7d4dc8179d62
postgres_image=docker.io/pgvector/pgvector@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f
redis_image=docker.io/library/redis@sha256:8ee762cfc4d740ebe5f1371b108487a129cf5fd68b40156d183fc17f0ae512dc

command -v "$docker" "$fnpack" curl python3 sha256sum >/dev/null
mkdir -p "$output"
output=$(cd "$output" && pwd)
package_version=$(awk -F= '$1 == "version" { print $2 }' "$here/package/manifest")
output_package="AFFiNE-$affine_version-fnos-x86_64-r${package_version##*-}.fpk"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
stage="$work/affine"
cp -R "$here/package" "$stage"
mkdir -p "$stage/app/server" "$stage/app/runtime/"{bin,pg,yarn} \
  "$stage/app/ui/images" "$stage/app/licenses" "$stage/wizard"
# fnpack requires every lifecycle hook, including the ones with no custom work.
for hook in install_init upgrade_callback uninstall_callback config_init; do
  printf '#!/bin/bash\nexit 0\n' >"$stage/cmd/$hook"
  chmod 0755 "$stage/cmd/$hook"
done
for hook in upgrade_init uninstall_init; do
  printf '%s\n' '#!/bin/bash' 'exec "$(dirname "$0")/main" stop' >"$stage/cmd/$hook"
  chmod 0755 "$stage/cmd/$hook"
done

for image in "$affine_image" "$postgres_image" "$redis_image"; do
  "$docker" pull --platform linux/amd64 "$image" >&2
done

image_tar() {
  local image=$1 destination=$2
  shift 2
  "$docker" run --rm --network none --platform linux/amd64 --entrypoint tar "$image" -c "$@" |
    tar -x -C "$destination"
}

image_tar "$affine_image" "$stage/app/server" --exclude='./e2e' -C /app .
# The upstream image retains workspace links even though its bundled server
# no longer refers to those source directories. fnOS follows links when setting ACLs.
for workspace in s3-compat server server-native; do
  link="$stage/app/server/node_modules/@affine/$workspace"
  if [[ -L $link && ! -e $link ]]; then
    unlink "$link"
  fi
done
image_tar "$affine_image" "$stage/app/runtime/bin" -C /usr/local/bin node
image_tar "$affine_image" "$stage/app/runtime/yarn" -C /opt/yarn-v1.22.22 .
image_tar "$affine_image" "$stage/app/licenses" -C /usr/local LICENSE
mv "$stage/app/licenses/LICENSE" "$stage/app/licenses/node.txt"
cp "$repo/LICENSE" "$stage/app/licenses/AFFiNE.txt"

image_tar "$redis_image" "$stage/app/runtime/bin" -C /usr/local/bin redis-server redis-cli
curl -fsSL https://raw.githubusercontent.com/redis/redis/7.2.17/COPYING -o "$stage/app/licenses/redis.txt"
printf '%s  %s\n' 97f0a15b7bbae580d2609dad2e11f1956ae167be296ab60f4691ab9c30ee9828 \
  "$stage/app/licenses/redis.txt" | sha256sum -c

# Keep PostgreSQL's bin/lib/share layout so it can locate its assets after installation.
# PostgreSQL and Redis execute directly on fnOS. Images only provide build inputs.
"$docker" run --rm -i --network none --platform linux/amd64 --entrypoint sh "$postgres_image" -s <<'PG' |
set -eu
mkdir -p /tmp/deps /tmp/pg-licenses
pg=/usr/lib/postgresql/16
ldd "$pg"/bin/postgres "$pg"/bin/initdb "$pg"/bin/pg_ctl "$pg"/bin/psql \
  "$pg"/bin/createdb "$pg"/lib/pgcrypto.so "$pg"/lib/vector.so > /tmp/ldd
if grep -q 'not found' /tmp/ldd; then cat /tmp/ldd >&2; exit 1; fi
awk '/ => \// { print $3 }' /tmp/ldd | sort -u | while read -r lib; do
  name=${lib##*/}
  case "$name" in
    libc.so.*|libm.so.*|libpthread.so.*|libdl.so.*|librt.so.*|libresolv.so.*)
      continue ;; # Use fnOS glibc with its matching loader.
  esac
  cp -L "$lib" "/tmp/deps/$name"
  file=$(readlink -f "$lib")
  owner=$(dpkg-query -S "$file" 2>/dev/null || dpkg-query -S "${file#/usr}" 2>/dev/null || true)
  package=${owner%%:*}
  if [ -n "$package" ] && [ -f "/usr/share/doc/$package/copyright" ]; then
    cp -L "/usr/share/doc/$package/copyright" "/tmp/pg-licenses/$package.txt"
  fi
done
cp -L /usr/share/doc/postgresql-16/copyright /tmp/pg-licenses/postgresql.txt
cp /usr/share/doc/pgvector/LICENSE /tmp/pg-licenses/pgvector.txt

tar -c --exclude='usr/lib/postgresql/16/lib/bitcode' \
  --exclude='usr/lib/postgresql/16/lib/llvmjit*' \
  -C / usr/lib/postgresql/16 usr/share/postgresql/16 \
  usr/share/postgresql/postgresql.conf.sample -C /tmp deps pg-licenses
PG
  tar -x -C "$stage/app/runtime/pg"

mv "$stage/app/runtime/pg/pg-licenses" "$stage/app/licenses/postgresql"

# The Windows icon contains a full-size PNG for the 256px entry.
cp "$repo/packages/frontend/apps/electron/resources/icons/icon_stable_64x64.png" "$stage/ICON.PNG"
python3 - "$repo/packages/frontend/core/public/imgs/app-icon-stable.ico" "$stage/ICON_256.PNG" <<'ICO'
import pathlib
import struct
import sys

icon = pathlib.Path(sys.argv[1]).read_bytes()
for entry in range(struct.unpack_from('<H', icon, 4)[0]):
    width, height, _, _, _, _, size, offset = struct.unpack_from('<BBBBHHII', icon, 6 + entry * 16)
    if width == height == 0 and icon[offset:offset + 8] == b'\x89PNG\r\n\x1a\n':
        pathlib.Path(sys.argv[2]).write_bytes(icon[offset:offset + size])
        break
else:
    sys.exit('256px PNG not found in the AFFiNE icon file')
ICO
cp "$stage/ICON.PNG" "$stage/app/ui/images/icon_64.png"
cp "$stage/ICON_256.PNG" "$stage/app/ui/images/icon_256.png"

cat >"$stage/app/BUILD-SOURCES.txt" <<SOURCES
AFFiNE Web / self-host server: https://github.com/toeverything/AFFiNE/tree/6ba9044458fb571d7bdf34ac05d5cdeac6c8aee4
AFFiNE and Node.js 22 build input: $affine_image
PostgreSQL 16 / pgvector build input: $postgres_image
Redis 7.2 build input: $redis_image
SOURCES

python3 - "$stage" "$affine_version" <<'PY'
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
manifest = dict(line.split('=', 1) for line in (root / 'manifest').read_text().splitlines())
entry = json.loads((root / 'app/ui/config').read_text())['.url'][manifest['desktop_applaunchname']]
server = root / 'app/server'
pg_share = root / 'app/runtime/pg/usr/share/postgresql/16'
broken = [str(path.relative_to(root)) for path in (root / 'app').rglob('*')
          if path.is_symlink() and not path.exists()]
if broken:
    sys.exit('Broken package links:\n' + '\n'.join(sorted(broken)))
assert (pg_share / 'postgresql.conf.sample').is_file()
assert entry['port'] == manifest['service_port']
assert json.loads((server / 'package.json').read_text())['version'] == sys.argv[2]
for relative in ('dist/main.js', 'dist/server-native.x64.node', 'schema.prisma',
                 'static/index.html', 'static/mobile/index.html',
                 'static/admin/index.html', 'scripts/self-host-predeploy.js'):
    assert (server / relative).is_file(), relative
PY

cp "$stage/wizard/install" "$stage/wizard/config"

(
  cd "$work"
  if [[ ${FNOS_SIGN:-0} == 1 ]]; then
    "$fnpack" build -d "$stage"
  else
    "$fnpack" build -d "$stage" --nosign
  fi
  mv -- affine.fpk "$output/$output_package"
)
(
  cd "$output"
  sha256sum "$output_package" >"$output_package.sha256"
)
printf '%s\n' "$output/$output_package"
