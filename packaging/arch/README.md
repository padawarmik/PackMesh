# PackMesh Arch package

The package targets Arch Linux and CachyOS on `x86_64`. The release workflow publishes a signed pacman repository as GitHub Release assets; this avoids maintaining a separate hosting site. The stable URL is the repository's latest-release download URL:

`https://github.com/padawarmik/PackMesh/releases/latest/download/`

## INSTALL

Follow the [agent Quick Start](../../README.md#quick-start) to verify the signing key, install the package and pair the device.

## RELEASING

Increase the stable `package.version` in Cargo.toml, update Cargo.lock and
`pkgver` in PKGBUILD in the same PR. After the Rust workflow checks pass on
`main`, the release job compares against the pre-push commit and existing stable
tags. It creates `vX.Y.Z` at the tested SHA only for a new higher version.
Unchanged versions and existing tags are skipped. No additional secret is needed.

Because GitHub suppresses push triggers for tags created by `GITHUB_TOKEN`, the
job explicitly dispatches both publishers at the new tag. If a dispatch fails,
verify the tag SHA and rerun only the missing publisher, e.g.:

```sh
gh workflow run arch-release.yml --ref vX.Y.Z
gh workflow run publish.yml --ref vX.Y.Z
```

Manual tag pushes still work. Never move an existing release tag.

`arch-release.yml` has two jobs:

- `build` compiles and runs `makepkg` with no secrets. It also runs `test.sh`: Cargo.toml, Cargo.lock and `pkgver` must match, `pkgrel >= 1`, no epoch, and an upgrade from `0.1.0.r306acf1-1`. On a tag, `vX.Y.Z` must equal `pkgver`.
- `sign-and-publish` only gets the package artifact and the `GPG_PRIVATE_KEY`/`GPG_KEY_ID` secrets. It signs the package and repo db, exports `packmesh-signing-key.asc`, writes and verifies `SHA256SUMS`, and on tags publishes the GitHub Release with generated notes. Put the key fingerprint in the release notes.

Pull requests run the same pipeline as a dry run. The key is a throwaway, no secrets are used, and nothing is published. Configure the two secrets separately; this PR does not create them.

The first release is `0.1.1-1`, without an epoch. `vercmp 0.1.0.r306acf1-1 0.1.1-1` returns `-1`, so `pacman -Syu` upgrades the existing local build. Do not add an epoch: it puts `:` in the file name, and GitHub Releases rewrites it, which breaks the repo db. Bump `pkgrel` for packaging-only changes.
