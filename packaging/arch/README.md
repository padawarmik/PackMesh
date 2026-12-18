# PackMesh Arch package

The package targets Arch Linux and CachyOS on `x86_64`. The release workflow publishes a signed pacman repository as GitHub Release assets; this avoids maintaining a separate hosting site. The stable URL is the repository's latest-release download URL:

`https://github.com/padawarmik/PackMesh/releases/latest/download/`

## INSTALL

Follow the [agent Quick Start](../../README.md#quick-start) to verify the signing key, install the package and pair the device.

## RELEASING

`arch-release.yml` is called by the release workflow at the reviewed tag.
It has no manual dispatch or direct tag trigger. Never move an existing tag.

| Tag | Cargo.toml and Cargo.lock | Arch `pkgver` | Debian version |
| --- | --- | --- | --- |
| `v1.2.3-rc.10` | `1.2.3-rc.10` | `1.2.3rc10` | `1.2.3~rc.10-1` |
| `v1.2.3` | `1.2.3` | `1.2.3` | `1.2.3-1` |

Use a positive RC number without leading zeros. Both package managers sort RCs
numerically before the corresponding stable release. RCs are GitHub prereleases
and never replace the stable repository at `releases/latest/download/`.

The Arch and Debian jobs build without signing credentials. The signing job
receives only the packages and a separate `CHANGELOG.md` artifact for release
notes, not a checkout. It signs both packages and the pacman database, exports
`packmesh-signing-key.asc`, and verifies signatures and `SHA256SUMS` before
publishing. The caller must pass `GPG_PRIVATE_KEY` and `GPG_KEY_ID`.

Pull requests exercise the same packaging and signing steps with a disposable
key and never publish.

The first release is `0.1.1-1`, without an epoch. `vercmp 0.1.0.r306acf1-1 0.1.1-1` returns `-1`, so `pacman -Syu` upgrades the existing local build. Do not add an epoch: it puts `:` in the file name, and GitHub Releases rewrites it, which breaks the repo db. Bump `pkgrel` for packaging-only changes.
