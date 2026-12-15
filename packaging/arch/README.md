# PackMesh Arch package

The package targets Arch Linux and CachyOS on `x86_64`. The release workflow publishes a signed pacman repository as GitHub Release assets; this avoids maintaining a separate hosting site. The stable URL is the repository's latest-release download URL:

`https://github.com/padawarmik/PackMesh/releases/latest/download/`

## INSTALL

Follow the [agent Quick Start](../../README.md#quick-start) to verify the signing key, install the package and pair the device.

## RELEASING

Create and push a tag matching `Cargo.toml` and `PKGBUILD` exactly, for example:

```sh
git tag v0.1.1
git push origin v0.1.1
```

`arch-release.yml` has two jobs:

- `build` compiles and runs `makepkg` with no secrets. It also runs `test.sh`: Cargo.toml, Cargo.lock and `pkgver` must match, `pkgrel >= 1`, no epoch, and an upgrade from `0.1.0.r306acf1-1`. On a tag, `vX.Y.Z` must equal `pkgver`.
- `sign-and-publish` only gets the package artifact and the `GPG_PRIVATE_KEY`/`GPG_KEY_ID` secrets. It signs the package and repo db, exports `packmesh-signing-key.asc`, writes and verifies `SHA256SUMS`, and on tags publishes the GitHub Release with generated notes. Put the key fingerprint in the release notes.

Pull requests run the same pipeline as a dry run. The key is a throwaway, no secrets are used, and nothing is published. Configure the two secrets separately; this PR does not create them.

The first release is `0.1.1-1`, without an epoch. `vercmp 0.1.0.r306acf1-1 0.1.1-1` returns `-1`, so `pacman -Syu` upgrades the existing local build. Do not add an epoch: it puts `:` in the file name, and GitHub Releases rewrites it, which breaks the repo db. Bump `pkgrel` for packaging-only changes.
