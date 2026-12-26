# Packages are made by xtask with each system's own tools

`cargo xtask bundle` makes everything that is handed out, on a developer's machine and in the release workflow alike: an app, a `.zip` and a `.dmg` on macOS; a `.deb`, an `.rpm`, an AppImage and a `.tar.gz` on Linux. `xtask` is a crate of this repository, so the pinned Rust toolchain is all that is needed to run it. The web editor's build and the checks are commands of it too.

**How.** It builds the release, lays the files out, and calls the tools the systems already have: `codesign`, `ditto` and `hdiutil`; `tar`, `dpkg-deb`, `rpmbuild` and `appimagetool`. The texts in the packages are templates in `packaging/`. It looks for the tools it will need before it builds anything, and names those that are missing.

**Why not a bundler.** Rune's command line tool has one, and it makes no `.rpm`. There is little to bundle: one program, an icon set and a few texts. How a package is made can be read in two short files (`xtask/src/macos.rs`, `xtask/src/linux.rs`).

**Linux.** The program needs at least the glibc it was linked against. `packaging/linux/Dockerfile` describes an Ubuntu 22.04 container to build in, which gives glibc 2.35, and the version the `.deb` and the `.rpm` ask for is read out of the finished program. ADR 0028 left the AppImage out because linuxdeploy, which gathers the libraries for one, failed on newer distributions. Sakuban's AppImage carries no libraries, so `appimagetool` makes it alone and linuxdeploy is not needed.

**macOS.** The app needs macOS 13. It is signed for the machine that made it only, unless `APPLE_SIGN_IDENTITY` names a certificate; with the `APPLE_NOTARY_*` settings as well, Apple is asked to notarise it.

**Releasing.** A tag builds the packages on GitHub's machines for macOS and Linux, each for arm64 and x86_64, and puts them with their checksums in a draft release that a person publishes.

**What it costs.** What a bundler would know is ours to know: names of packages the program depends on, folders, signing. Each system's packages can be made only on that system. And nothing updates an installed app; a new version is installed like the first one.
