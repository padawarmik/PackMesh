# PackMesh package repositories

Pages is opt-in. Set **Settings → Pages → Source: GitHub Actions** and the
repository variable `PACKMESH_PAGES=true` to enable the separate Pages job.
Publish only `site/` from a trusted stable release. Keep the existing GitHub
Release assets, names and `releases/latest/download` endpoint: Arch self-update
still relies on that URL. Pages is an additional distribution channel, not a
replacement. The builder neither uploads anything nor changes client settings.

## Build on Ubuntu

Use Bash, `dpkg-dev` (dpkg-scanpackages), `gnupg`, `gpgv`, `gzip`, `diffutils`,
`coreutils`, `findutils` and `grep`. No pacman or apt-utils needed for the build.
Export `GNUPGHOME` pointing at a private, dedicated directory with the release
secret key imported and ready for noninteractive signing. Set `GPG_KEY_ID` to
its full 40-hex fingerprint from trusted configuration, not from the artifact.
Use a disposable key and home for dry runs. Never upload that directory.

```bash
bash packaging/repos/build.sh repo site
```

`repo/` must contain the matching `packmesh-signing-key.asc`, at least one
`.deb` and `.pkg.tar.zst`, `packmesh.db`, `packmesh.files`, and a detached
`.sig` alongside each package and both databases. Supply databases built from
that same release. The script checks the exported key and signatures, copies
only the selected files (dereferencing repo-add links), and builds the flat
APT index. Use a new or empty output directory. The input is not modified.

- `site/packmesh-signing-key.asc`: public key. Verify its fingerprint through
  an independent trusted channel before trusting it on either platform.
- `site/arch/x86_64/`: signed pacman databases and packages. For a Pages client
  with the verified key locally trusted, use `[packmesh]` with
  `SigLevel = Required DatabaseRequired TrustedOnly` and
  `Server = https://OWNER.github.io/REPO/arch/$arch`.
- `site/apt/`: Debian packages and signatures, `Packages`, `Packages.gz`,
  `Release` and clear-signed `InRelease`. With the verified armored key at
  `/etc/apt/keyrings/packmesh.asc`, the flat source line is:

```text
deb [arch=amd64 signed-by=/etc/apt/keyrings/packmesh.asc] https://OWNER.github.io/REPO/apt/ ./
```

Replace `https://OWNER.github.io/REPO` with the actual Pages base URL.

## Disposable integration test

Run `bash packaging/repos/test.sh` as an ordinary user. In addition to the
build dependencies, use `apt`, `dpkg`, `pacman-package-manager` (pacman and
repo-add), `fakeroot`, `libarchive-tools` and `zstd`. The test generates a
throwaway key and packages, uses only local file URLs and temporary client
state, downloads without installing, checks the pacman file index and rejects
damaged or missing signed inputs. The dpkg-scanpackages warning about missing
overrides is expected for a standalone repository.
