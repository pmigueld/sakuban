#!/bin/bash
set -euo pipefail

usage='usage: draft.sh tag folder'
tag=${1:?$usage}
cd "${2:?$usage}"
shasum -a 256 --check --strict SHA256SUMS

files=()
while read -r _ name; do
  files+=("${name#\*}")
done < SHA256SUMS
files+=(SHA256SUMS)

sizes() { for file in "${files[@]}"; do echo "$file $(($(wc -c < "$file")))"; done | LC_ALL=C sort; }
attached() { gh release view "$tag" --json assets --jq '.assets[] | "\(.name) \(.size)"' | LC_ALL=C sort; }

if gh release view "$tag" > /dev/null 2>&1; then
  if [ "$(gh release view "$tag" --json isDraft --jq .isDraft)" != true ]; then
    echo "$tag is already published, and what people have downloaded is not changed." >&2
    exit 1
  fi
  about=$(mktemp)
  trap 'rm -f "$about"' EXIT
  cat NOTES.md > "$about"
  gh release view "$tag" --json body --jq .body | tr -d '\r' | sed '/^<!-- the files -->$/,/^<!-- end of the files -->$/d' >> "$about"
  gh release edit "$tag" --draft --notes-file "$about"
else
  gh release create "$tag" --draft --verify-tag --title "Sakuban ${tag#v}" --notes-file NOTES.md --generate-notes
fi

attached | while read -r name _; do
  case " ${files[*]} " in
    *" $name "*) ;;
    *) gh release delete-asset "$tag" "$name" --yes < /dev/null ;;
  esac
done
gh release upload "$tag" --clobber "${files[@]}"

if ! difference=$(diff <(sizes) <(attached)); then
  printf 'The draft does not hold what was made:\n%s\n' "$difference" >&2
  exit 1
fi
echo "The draft of $tag holds ${#files[@]} files."
