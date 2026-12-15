# PackMesh Arch package

The package targets Arch Linux and CachyOS on `x86_64`. The release workflow publishes a signed pacman repository as GitHub Release assets; this avoids maintaining a separate hosting site. The stable URL is the repository's latest-release download URL:

`https://github.com/padawarmik/PackMesh/releases/latest/download/`

## INSTALL

Import the release signing key using its published fingerprint, then add this to `/etc/pacman.conf`:

```ini
[packmesh]
SigLevel = Required DatabaseOptional
Server = https://github.com/padawarmik/PackMesh/releases/latest/download
```

Refresh and install or upgrade:

```sh
sudo pacman -Sy
sudo pacman -S packmesh-agent
sudo pacman -Syu
```

Run `packmesh-setup` as the regular user. It pairs the agent, writes `~/.config/packmesh/agent.env`, and enables the user timer. The package installs `packmesh-agent.service` and `packmesh-agent.timer` under `/usr/lib/systemd/user`.

## RELEASING

Create and push a tag matching `Cargo.toml` and `PKGBUILD` exactly, for example:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The tag workflow rejects mismatches or `pkgrel < 1`, builds in `archlinux:latest`, signs the package and repository database with `GPG_PRIVATE_KEY` and `GPG_KEY_ID`, writes `SHA256SUMS`, and publishes generated release notes plus the package, detached signature, database files, and checksums. Configure those two GitHub Actions secrets separately; this PR does not create them.

The first release is `1:0.1.0-1`: `vercmp 0.1.0.r306acf1 1:0.1.0` returns `-1`, so it upgrades the existing local `0.1.0.r306acf1-1` package. The epoch is the minimal compatibility fix because plain `0.1.0-1` sorts lower. Future package updates should increment `pkgrel` when the version is unchanged.
