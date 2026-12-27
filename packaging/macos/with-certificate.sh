#!/bin/bash
set -euo pipefail

secrets=(APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGN_IDENTITY APPLE_NOTARY_KEY APPLE_NOTARY_KEY_ID APPLE_NOTARY_ISSUER)
missing=()
for secret in "${secrets[@]}"; do
  [ -n "${!secret:-}" ] || missing+=("$secret")
done
case ${#missing[@]} in
  0) ;;
  "${#secrets[@]}")
    echo "There is no Developer ID: the files are not signed for anyone else, and their names say so." >&2
    unset "${secrets[@]}"
    exec "$@"
    ;;
  *)
    echo "Signing needs all of ${secrets[*]}, or none of them. These are missing: ${missing[*]}" >&2
    exit 1
    ;;
esac

umask 077
work=$(mktemp -d)
keychain=$work/signing.keychain-db
password=$(head -c 24 /dev/urandom | base64)
trap 'security delete-keychain "$keychain" || true; rm -rf "$work"' EXIT

{
  security create-keychain -p "$password" "$keychain"
  security set-keychain-settings -lut 21600 "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$work/certificate.p12"
  security import "$work/certificate.p12" -P "$APPLE_CERTIFICATE_PASSWORD" -k "$keychain" -T /usr/bin/codesign
  rm "$work/certificate.p12"
  security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain"
  security list-keychains -d user -s "$keychain" login.keychain-db
} > /dev/null
printf '%s' "$APPLE_NOTARY_KEY" > "$work/notary.p8"
export APPLE_NOTARY_KEY=$work/notary.p8
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
"$@"
