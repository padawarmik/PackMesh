// Never remove these remotely. The dashboard mirrors this list in
// web/src/inventory.ts; web/tests/removal.test.mjs compares both.
const NAMES: &[&str] = &[
    "base",
    "base-files",
    "base-passwd",
    "filesystem",
    "glibc",
    "libc6",
    "bash",
    "sh",
    "dash",
    "coreutils",
    "util-linux",
    "systemd",
    "init",
    "dbus",
    "sudo",
    "doas",
    "polkit",
    "pam",
    "shadow",
    "passwd",
    "pacman",
    "apt",
    "dpkg",
    "flatpak",
    "grub",
    "mkinitcpio",
    "dracut",
    "networkmanager",
    "network-manager",
    "openssh",
    "openssh-server",
    "ca-certificates",
    "linux",
    "packmesh",
    "cryptsetup",
    "lvm2",
    "mdadm",
    "shim-signed",
];
const PREFIXES: &[&str] = &[
    "packmesh-",
    "linux-",
    "systemd-",
    "grub-",
    "initramfs-",
    "libpam-",
    "cryptsetup-",
];
const SUFFIXES: &[&str] = &["-keyring"];

pub fn protected_package(name: &str) -> bool {
    let base = name.split(':').next().unwrap_or_default();
    NAMES.contains(&base)
        || PREFIXES.iter().any(|prefix| base.starts_with(prefix))
        || SUFFIXES.iter().any(|suffix| base.ends_with(suffix))
}
