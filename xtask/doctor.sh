#!/bin/sh
root=$(cd "$(dirname "$0")/.." && pwd)
system=$(uname -s)
cargo_home=${CARGO_HOME:-$HOME/.cargo}
rustup_home=${RUSTUP_HOME:-$HOME/.rustup}
RUSTUP_AUTO_INSTALL=0
export RUSTUP_AUTO_INSTALL
failed=0

ok() { printf '  ok       %-18s %s\n' "$1" "$2"; }
warning() {
  printf '  warning  %-18s %s\n' "$1" "$2"
  [ -z "$3" ] || printf '           fix: %s\n' "$3"
}
missing() {
  failed=1
  printf '  missing  %-18s %s\n' "$1" "$2"
  [ -z "$3" ] || printf '           fix: %s\n' "$3"
}
has() { command -v "$1" >/dev/null 2>&1; }
needs() { if has "$1"; then ok "$1" "found"; else missing "$1" "not found" "$2"; fi; }
wishes() { if has "$1"; then ok "$1" "found"; else warning "$1" "not found; $2" "$3"; fi; }
locked() { sed -n "/^name = \"$1\"\$/{n;s/^version = \"\(.*\)\"\$/\1/p;q;}" "$root/Cargo.lock"; }

install='install it with your system package manager:'
family=
if [ "$system" = Darwin ]; then
  install='brew install'
elif [ -r /etc/os-release ]; then
  family=$(sed -n 's/^ID=//p; s/^ID_LIKE=//p' /etc/os-release | tr -d '"' | tr '\n' ' ')
  case " $family " in
    *' fedora '*) install='sudo dnf install' ;;
    *' debian '* | *' ubuntu '*) install='sudo apt install' ;;
    *' arch '*) install='sudo pacman -S --needed' ;;
  esac
fi
tools="$install"
[ "$system" = Darwin ] && tools='xcode-select --install #'

echo 'Everywhere'
case $system in
  Darwin | Linux) ;;
  *) warning "$system" 'Sakuban runs on macOS and Linux' '' ;;
esac
needs git "$tools git"
needs ps "$tools procps"
[ "$system" = Linux ] && needs setsid "$install util-linux"
needs cc "$tools gcc"

echo 'Rust'
channel=$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$root/rust-toolchain.toml")
if ! has rustup && [ ! -x "$cargo_home/bin/rustup" ]; then
  missing rustup "not found; it installs Rust $channel, which rust-toolchain.toml asks for" "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
elif ! has cargo; then
  missing cargo "not on PATH" "add $cargo_home/bin to PATH"
else
  ok cargo "found"
  toolchain=
  for folder in "$rustup_home/toolchains/$channel" "$rustup_home/toolchains/$channel"-*; do
    [ -x "$folder/bin/rustc" ] && toolchain=$folder && break
  done
  if [ -z "$toolchain" ]; then
    missing "Rust $channel" "not installed" "rustup toolchain install $channel --profile minimal --component clippy,rustfmt"
  else
    ok "Rust $channel" "installed"
    for tool in clippy-driver rustfmt; do
      [ -x "$toolchain/bin/$tool" ] || missing "$tool" "not in Rust $channel" "rustup component add --toolchain $channel clippy rustfmt"
    done
    if [ -d "$toolchain/lib/rustlib/wasm32-unknown-unknown" ]; then
      ok wasm32 "installed"
    else
      missing wasm32 "Rust for the web is not installed" "rustup target add --toolchain $channel wasm32-unknown-unknown"
    fi
  fi
  if [ -n "$RUSTUP_TOOLCHAIN" ] && [ "${RUSTUP_TOOLCHAIN%%-*}" != "$channel" ]; then
    warning RUSTUP_TOOLCHAIN "$RUSTUP_TOOLCHAIN replaces the pinned Rust $channel" 'unset RUSTUP_TOOLCHAIN'
  fi
fi

echo 'Web editor and models'
bindgen=$(locked wasm-bindgen)
found=$(wasm-bindgen --version 2>/dev/null | sed 's/^wasm-bindgen \([^ ]*\).*/\1/')
if [ "$found" = "$bindgen" ]; then
  ok wasm-bindgen "$found"
else
  missing wasm-bindgen "${found:-not found}; Cargo.lock wants $bindgen" "cargo install wasm-bindgen-cli --locked --version $bindgen"
fi
needs python3 "$tools python3"
needs tla-mc 'cargo install tla-mc --locked --version 0.3.0'

if [ "$system" = Darwin ]; then
  echo 'macOS'
  if tools_at=$(xcode-select -p 2>/dev/null); then ok xcode-select "$tools_at"; else missing xcode-select 'the command line tools are not installed' 'xcode-select --install'; fi
fi

if [ "$system" = Linux ]; then
  echo 'Linux desktop'
  libraries=$( (ldconfig -p || /sbin/ldconfig -p) 2>/dev/null)
  library() {
    case $libraries in
      *"$1"*) ok "$1" "found" ;;
      *) missing "$1" "not found" "$install $2" ;;
    esac
  }
  case $install in
    *apt*) names='libvulkan1 libxkbcommon0 libxkbcommon-x11-0 libwayland-client0 libfontconfig1 libssl3' ;;
    *dnf*) names='vulkan-loader libxkbcommon libxkbcommon-x11 libwayland-client fontconfig openssl-libs' ;;
    *) names='vulkan-icd-loader libxkbcommon libxkbcommon-x11 wayland fontconfig openssl' ;;
  esac
  for file in libvulkan.so.1 libxkbcommon.so.0 libxkbcommon-x11.so.0 libwayland-client.so.0 libfontconfig.so.1 libssl.so.3; do
    library "$file" "${names%% *}"
    names=${names#* }
  done
  echo 'Packages'
  wishes dpkg-deb 'no .deb can be made' "$install dpkg"
  wishes rpmbuild 'no .rpm can be made' "$install rpm-build"
  if [ -x "$APPIMAGETOOL" ]; then
    ok appimagetool "$APPIMAGETOOL"
  else
    wishes appimagetool 'no AppImage can be made' 'https://github.com/AppImage/appimagetool/releases'
  fi
fi

echo 'Optional'
if has docker; then
  if docker info >/dev/null 2>&1; then ok docker 'running'; else warning docker 'installed, but not running' 'start Docker'; fi
else
  warning docker 'not found; agents cannot run in containers' 'https://docs.docker.com/get-started/get-docker/'
fi
wishes sbx 'agents cannot run in Docker Sandboxes' 'https://docs.docker.com/ai/sandboxes/'
exit $failed
