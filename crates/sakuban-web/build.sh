#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
page="$root/crates/sakuban-web/page"
out="$root/target/web"
flags=()
while (($#)); do
  case $1 in
    --out) out=$2; shift 2 ;;
    *) flags+=("$1"); shift ;;
  esac
done

cd "$root"
rune=${RUNE_CHECKOUT:-$(cargo metadata --format-version 1 --locked --filter-platform wasm32-unknown-unknown | python3 -I -c '
import json, pathlib, sys
packages = json.load(sys.stdin)["packages"]
manifest = next(package["manifest_path"] for package in packages if package["name"] in ("rune", "rune-ui"))
print(next(folder for folder in pathlib.Path(manifest).parents if (folder / "scripts/web-build.sh").is_file()))
')}

case " ${flags[*]-} " in
  *" --dev "* | *" --size "*) ;;
  *) flags+=(--size) ;;
esac

"$rune/scripts/web-build.sh" sakuban-web --no-html --out "$out" ${flags[@]+"${flags[@]}"}

python3 -I - "$page" "$out" <<'PY'
import hashlib, pathlib, re, sys

page, out = map(pathlib.Path, sys.argv[1:])

for name in ("app.d.ts", "app_bg.wasm.d.ts", "assets.json"):
    (out / name).unlink(missing_ok=True)
for file in out.glob("spell.*.wasm"):
    file.unlink()

def mark(data):
    return hashlib.sha256(data).hexdigest()[:16]

marks = {name: mark((out / name).read_bytes()) for name in ("app.js", "app_bg.wasm")}

def stamped(name):
    text = (page / name).read_text()
    return re.sub(r"@([\w.]+)@", lambda found: marks[found[1]], text).encode()

for name in ("page.css", "boot.js", "index.html"):
    data = stamped(name)
    marks[name] = mark(data)
    (out / name).write_bytes(data)

for file in page.iterdir():
    if file.name not in marks:
        (out / file.name).write_bytes(file.read_bytes())
PY
echo "The page is in $out"
