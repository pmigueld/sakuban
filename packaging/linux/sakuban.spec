%global __strip /bin/true
%global debug_package %{nil}

Name: sakuban
Version: @VERSION@
Release: 1
Summary: A living specification that agents build from
License: MIT
URL: https://github.com/pmigueld/sakuban
AutoReqProv: no
Requires: glibc >= @GLIBC@
Requires: vulkan-loader
Requires: libxkbcommon
Requires: libxkbcommon-x11
Requires: libwayland-client
Requires: fontconfig
Requires: openssl-libs
Requires: procps-ng
Requires: util-linux
Recommends: mesa-vulkan-drivers
Recommends: git
Recommends: xdg-desktop-portal
Recommends: libX11

%description
You write one Markdown document, split across as many files as it needs.
Coding agents implement sections of it in the background, each in its own
git worktree. You read their work side by side and keep what is good.

%install
mkdir -p %{buildroot}
cp -a @TREE@/. %{buildroot}/

%files
%{_bindir}/sakuban
%{_datadir}/applications/app.sakuban.desktop.desktop
%{_datadir}/metainfo/app.sakuban.desktop.metainfo.xml
%{_datadir}/icons/hicolor/*/apps/app.sakuban.desktop.*
%{_datadir}/doc/sakuban/copyright
%{_datadir}/doc/sakuban/third-party.txt
