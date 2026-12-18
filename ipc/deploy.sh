#!/bin/bash
# Only rua runtime files go to the IPC. No build tools or SSH settings are sent.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -f "$tmp/site.json"; rmdir "$tmp"' EXIT
node ../site.js --ipc > "$tmp/site.json"
target="$(node ../wired.js)"
args=()
while IFS= read -r arg; do args+=("$arg"); done <<< "$target"
COPYFILE_DISABLE=1 /usr/bin/tar -cf - control.cjs supervise.py sensors.py gripper.py site_config.py -C "$tmp" site.json | /usr/bin/ssh "${args[@]}" '
set -eu
umask 077
test "$HOME" = "/home/$(id -un)" || { echo "Expected /home/<user>" >&2; exit 1; }
base="$HOME/.local/share/rua-public"
if [ ! -e "$base" ]; then mkdir -p "$base"; touch "$base/.rua-owned"; fi
test ! -L "$base" && test -f "$base/.rua-owned" || exit 2
cd "$base"
exec 9>>.instance
flock -n 9 || { echo "Stop the workbench before deploying" >&2; exit 3; }
test ! -e .rua-pending-step && test ! -L .rua-pending-step || exit 4
t=$(mktemp -d ./deploy.XXXXXX)
tar -xf - -C "$t"
node --check "$t/control.cjs"
python3 -B -c "import ast,sys; [ast.parse(open(f).read()) for f in sys.argv[1:]]" "$t"/*.py
(cd "$t" && python3 -B -c "from site_config import read_devices; read_devices()")
for f in gripper.py site_config.py control.cjs supervise.py sensors.py site.json; do
    mv -T "$t/$f" "./$f"
done
rmdir "$t"
echo "rua runtime installed. No service started."
'
