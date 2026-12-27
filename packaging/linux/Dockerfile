FROM ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f

ARG RUST=1.99.1
ARG RUSTUP=1.29.4
ARG RUSTUP_SHA256_aarch64=62688ed6e38d7331725d3d7d6029811188350be85d74f07f6edf22929a8a9125
ARG RUSTUP_SHA256_x86_64=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
ARG APPIMAGETOOL_SHA256_aarch64=f0837e7448a0c1e4e650a93bb3e85802546e60654ef287576f46c71c126a9158
ARG APPIMAGETOOL_SHA256_x86_64=ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0
ARG RUNTIME_SHA256_aarch64=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444
ARG RUNTIME_SHA256_x86_64=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl desktop-file-utils file git appstream imagemagick jq pkg-config procps rpm \
    libfontconfig1 libvulkan1 libwayland-client0 libxkbcommon0 libxkbcommon-x11-0 mesa-vulkan-drivers \
    openbox x11-utils xauth xclip xdotool xvfb \
    && rm -rf /var/lib/apt/lists/*

RUN set -eu; arch=$(uname -m); \
    eval "tool=\$APPIMAGETOOL_SHA256_$arch runtime=\$RUNTIME_SHA256_$arch"; \
    from=https://github.com/AppImage; mkdir -p /opt/appimage; cd /opt/appimage; \
    curl --proto '=https' --tlsv1.2 -fsSLo appimagetool "$from/appimagetool/releases/download/1.9.1/appimagetool-$arch.AppImage"; \
    curl --proto '=https' --tlsv1.2 -fsSLo runtime "$from/type2-runtime/releases/download/20251108/runtime-$arch"; \
    printf '%s  appimagetool\n%s  runtime\n' "$tool" "$runtime" | sha256sum --check --strict; \
    chmod +x appimagetool

RUN useradd --create-home --shell /bin/bash builder && mkdir -p /work /target && chown builder: /work /target
USER builder
ENV PATH=/home/builder/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    CARGO_TARGET_DIR=/target \
    APPIMAGETOOL=/opt/appimage/appimagetool \
    APPIMAGE_RUNTIME=/opt/appimage/runtime \
    APPIMAGE_EXTRACT_AND_RUN=1
RUN set -eu; arch=$(uname -m); eval "sum=\$RUSTUP_SHA256_$arch"; cd /tmp; \
    curl --proto '=https' --tlsv1.2 -fsSLo rustup-init "https://static.rust-lang.org/rustup/archive/$RUSTUP/$arch-unknown-linux-gnu/rustup-init"; \
    printf '%s  rustup-init\n' "$sum" | sha256sum --check --strict; chmod +x rustup-init; \
    ./rustup-init -y --profile minimal --component clippy,rustfmt --default-toolchain "$RUST"; rm rustup-init; \
    git config --global user.name builder && git config --global user.email builder@localhost
RUN mkdir -p "$HOME/.cargo/registry" "$HOME/.cargo/git"
WORKDIR /work
