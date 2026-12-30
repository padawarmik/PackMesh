import { explicitSelection, identifier, stage, type Installed } from "./inventory.ts";
import { availableTemplates, managed, packageKey, type Device, type Profiles } from "./profiles.ts";

// Names that often appear next to the starter groups. They only produce a proposal, so a
// package missing here is listed as unsorted instead of being guessed.
const known: Profiles["groups"] = {
  base: [
    "bat", "duf", "eza", "fastfetch", "fd", "fish", "fzf", "man-pages", "micro", "nano", "plocate", "pv",
    "tree", "unrar", "which", "zoxide", "zsh",
  ],
  server: ["caddy", "fail2ban", "glances", "logrotate", "nginx", "prometheus-node-exporter", "snapper"],
  desktop: [
    "ark", "brave", "brave-bin", "chromium", "dolphin", "filelight", "flameshot", "gnome-calculator", "google-chrome",
    "gparted", "gwenview", "kate", "kcalc", "kitty", "konsole", "nautilus", "spectacle", "xfce4-terminal",
  ],
  development: [
    "clang", "claude-desktop", "code", "gdb", "github-cli", "go", "neovim", "opencode-bin", "opencode-desktop-bin",
    "rustup", "visual-studio-code-bin", "visualstudiocode",
  ],
  devops: ["helmfile", "kustomize", "opentofu"],
  networking: [
    "dnsmasq", "net-tools", "netbird-ui-bin", "networkmanager-openvpn", "nmap", "openvpn", "proton-vpn-gtk-app",
    "tailscale", "tcpdump", "wireguard-tools", "wireshark-qt",
  ],
  media: [
    "decibels", "gimp", "handbrake-cli", "haruna", "inkscape", "kdenlive", "krita", "obs-studio", "spotify",
    "spotify-launcher",
  ],
  gaming: [
    "bottles", "discord", "epic-games-launcher-bin", "heroic-games-launcher", "heroic-games-launcher-bin",
    "protonplus", "steam", "sunshine", "teamspeak",
  ],
  productivity: [
    "bitwarden", "chatgpt-bin", "libreoffice-fresh", "libreoffice-still", "signal-desktop", "slack-desktop",
    "telegram-desktop", "thunderbird",
  ],
  remote: ["anydesk-bin", "moonlight-qt", "rustdesk-bin"],
};

/** Undefined for entries without an installable name, such as the Windows registry. */
function key(item: Installed) {
  try {
    return packageKey(identifier(item, true));
  } catch {
    return undefined;
  }
}

function catalog() {
  const groups = new Map<string, string>();
  for (const source of [availableTemplates({}), known])
    for (const [group, names] of Object.entries(source))
      for (const name of names) groups.set(name, group);
  return groups;
}

/** Sort packages into groups: first those that already list the package, then by known names. */
export function suggestGroups(items: Installed[], profiles: Profiles) {
  const own = new Map<string, string>();
  for (const [group, names] of Object.entries(profiles.groups))
    for (const name of names) if (!own.has(packageKey(name))) own.set(packageKey(name), group);
  const names = catalog();
  const groups = new Map<string, Installed[]>();
  const rest: Installed[] = [];
  for (const item of items) {
    const id = key(item);
    if (!id) continue;
    // Flatpak and WinGet IDs end with the program name, as in org.videolan.VLC.
    const short = item.source === "flatpak" || item.source === "winget"
      ? item.name.split(".").at(-1)! : item.name;
    const group = own.get(id) ?? own.get(item.name) ?? names.get(short.toLowerCase());
    if (group) groups.set(group, [...groups.get(group) ?? [], item]);
    else rest.push(item);
  }
  return { groups, rest };
}

/** Packages installed explicitly, from the same source, on at least this many devices. */
export function commonPackages(inventories: Installed[][], atLeast: number) {
  const found = new Map<string, { item: Installed; count: number }>();
  for (const inventory of inventories)
    for (const item of explicitSelection(inventory).values()) {
      const id = key(item);
      if (!id) continue;
      const row = found.get(id) ?? { item, count: 0 };
      row.count++;
      found.set(id, row);
    }
  return [...found.values()].filter(row => row.count >= atLeast).map(row => row.item)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Put the picked packages into groups and assign those groups to devices, in one draft.
 * `gains` lists packages that are new in a device's profile and not installed there, as far
 * as its inventory is known.
 */
export function groupDraft(
  profiles: Profiles,
  picks: Map<string, Installed[]>,
  assign: string[],
  allowAur: boolean,
  devices: Pick<Device, "name" | "platform">[],
  installed = new Map<string, Installed[]>(),
) {
  let draft = structuredClone(profiles);
  const added: [string, string[]][] = [];
  for (const [name, items] of picks) {
    const present = new Set(draft.groups[name]?.map(packageKey));
    // Without new packages the group is only assigned.
    if (Object.hasOwn(draft.groups, name) && items.every(item => present.has(packageKey(identifier(item, allowAur))))) continue;
    const result = stage(draft, { kind: Object.hasOwn(draft.groups, name) ? "group" : "new", name }, items, allowAur, devices);
    draft = result.draft;
    added.push([name, result.added]);
  }
  let assigned = false;
  for (const id of assign) {
    const { groups } = draft.devices[id];
    const missing = [...picks.keys()].filter(name => !groups.includes(name));
    assigned ||= !!missing.length;
    draft.devices[id].groups = [...groups, ...missing];
  }
  // Reuse the message of an empty selection.
  if (!added.length && !assigned) stage(profiles, { kind: "new", name: "-" }, [], allowAur);
  const gains: [string, string[]][] = [];
  for (const { name, platform } of devices) {
    if (!Object.hasOwn(profiles.devices, name)) continue;
    const before = managed(profiles, name, platform);
    const present = new Set(installed.get(name)?.map(key));
    const gained = [...managed(draft, name, platform)].filter(pkg => !before.has(pkg) && !present.has(packageKey(pkg)));
    if (gained.length) gains.push([name, gained]);
  }
  return { draft, added, gains };
}
