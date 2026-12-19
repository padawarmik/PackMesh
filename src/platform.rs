use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    #[default]
    Arch,
    Debian,
    Ubuntu,
    Windows,
}

impl Platform {
    pub fn detect() -> std::io::Result<Self> {
        let release = match std::fs::read_to_string("/etc/os-release") {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::read_to_string("/usr/lib/os-release")?
            }
            other => other?,
        };
        Self::from_release(&release)
    }
    pub fn from_release(release: &str) -> std::io::Result<Self> {
        let invalid = || std::io::Error::other("unknown or malformed OS release");
        let field = |key| {
            let mut values = release.lines().filter_map(|line| line.strip_prefix(key));
            let raw = values.next().unwrap_or_default().trim();
            if values.next().is_some() {
                return Err(invalid());
            }
            let value = raw
                .strip_prefix('"')
                .and_then(|v| v.strip_suffix('"'))
                .or_else(|| raw.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
                .unwrap_or(raw);
            if !value
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._- ".contains(&b))
            {
                return Err(invalid());
            }
            Ok(value)
        };
        let id = field("ID=")?;
        let like = field("ID_LIKE=")?;
        if id.is_empty() || id.contains(' ') {
            return Err(invalid());
        }
        let family = |name| match name {
            "arch" | "archlinux" | "cachyos" | "manjaro" => Some(Self::Arch),
            "ubuntu" => Some(Self::Ubuntu),
            "debian" => Some(Self::Debian),
            _ => None,
        };
        family(id)
            .or_else(|| like.split_whitespace().find_map(family))
            .ok_or_else(invalid)
    }
    pub fn is_apt(self) -> bool {
        matches!(self, Self::Debian | Self::Ubuntu)
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Arch => "arch",
            Self::Debian => "debian",
            Self::Ubuntu => "ubuntu",
            Self::Windows => "windows",
        }
    }
    pub fn supports(self, name: &str) -> bool {
        if self == Self::Windows {
            let Some((source, id)) = name.split_once(':') else {
                return false;
            };
            return match source {
                "winget" => id.contains('.'),
                "choco" => id.len() <= 100 && !id.eq_ignore_ascii_case("all"),
                _ => false,
            } && id.len() <= 255
                && id.split('.').all(|part| {
                    part.as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphanumeric)
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                });
        }
        name.starts_with("flatpak:")
            || if self.is_apt() {
                valid_apt_name(name)
            } else {
                !name.contains(':') || name.starts_with("aur:")
            }
    }
}

pub fn valid_apt_name(package: &str) -> bool {
    let name = if let Some((name, arch)) = package.split_once(':') {
        if matches!(
            name,
            "aur" | "flatpak" | "apt" | "winget" | "choco" | "registry"
        ) || !matches!(
            arch,
            "amd64"
                | "i386"
                | "armhf"
                | "arm64"
                | "armel"
                | "ppc64el"
                | "s390x"
                | "riscv64"
                | "mipsel"
                | "mips64el"
        ) {
            return false;
        }
        name
    } else {
        package
    };
    name.len() >= 2
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"+.-".contains(&b))
}
