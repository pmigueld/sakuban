#!/bin/bash
set -euo pipefail
exec 3>&1 1>&2

usage='usage: sign.sh Sakuban.app folder/name [zip] [dmg]'
app=${1:?$usage}
name=${2:?$usage}
shift 2

settings=(APPLE_SIGN_IDENTITY APPLE_NOTARY_KEY APPLE_NOTARY_KEY_ID APPLE_NOTARY_ISSUER)
missing=()
for setting in "${settings[@]}"; do
  [ -n "${!setting:-}" ] || missing+=("$setting")
done
case ${#missing[@]} in
  0) signing=developer suffix='' ;;
  "${#settings[@]}") signing=adhoc suffix=-unsigned ;;
  *)
    echo "A Developer ID is used with all of ${settings[*]}, or not at all. These are missing: ${missing[*]}"
    exit 1
    ;;
esac

developer_id='=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]'
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

pack() { ditto -c -k --keepParent --sequesterRsrc "$1" "$2"; }

sign() {
  local path=$1
  shift
  case $signing in
    adhoc) codesign --force --sign - "$path" ;;
    developer) codesign --force --timestamp ${@+"$@"} --sign "$APPLE_SIGN_IDENTITY" "$path" ;;
  esac
}

notarise() {
  local sent=$1 stapled=$2 answer
  echo "Having Apple check $sent…"
  answer=$(xcrun notarytool submit "$sent" --key "$APPLE_NOTARY_KEY" --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER" --wait --timeout 1h --output-format json)
  if ! grep -Eq '"status" *: *"Accepted"' <<<"$answer"; then
    echo "Apple did not accept $sent: $answer"
    exit 1
  fi
  xcrun stapler staple "$stapled"
}

verify() {
  codesign --verify --strict "$1"
  case $signing in
    adhoc) ;;
    developer)
      codesign --verify --strict --test-requirement "$developer_id" "$1"
      xcrun stapler validate "$1"
      ;;
  esac
}

case $signing in
  adhoc) echo "Signing for this computer only (ad hoc)…" ;;
  developer) echo "Signing with the Developer ID…" ;;
esac
sign "$app" --options runtime
case $signing in
  adhoc) ;;
  developer)
    pack "$app" "$work/Sakuban.zip"
    notarise "$work/Sakuban.zip" "$app"
    ;;
esac
verify "$app"

for format in "$@"; do
  rm -f "$name.$format" "$name-unsigned.$format"
  file=$name$suffix.$format
  echo "Making $file…"
  case $format in
    zip)
      pack "$app" "$file"
      ditto -x -k "$file" "$work/unpacked"
      verify "$work/unpacked/Sakuban.app"
      ;;
    dmg)
      mkdir "$work/image"
      ditto "$app" "$work/image/Sakuban.app"
      ln -s /Applications "$work/image/Applications"
      hdiutil create -volname Sakuban -srcfolder "$work/image" -fs HFS+ -format ULFO "$file"
      case $signing in
        adhoc) hdiutil verify -quiet "$file" ;;
        developer)
          sign "$file"
          notarise "$file" "$file"
          verify "$file"
          ;;
      esac
      ;;
    *)
      echo "$usage"
      exit 1
      ;;
  esac
  if [ ! -s "$file" ]; then
    echo "$file is empty"
    exit 1
  fi
  echo "$file" >&3
done
