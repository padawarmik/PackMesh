import { t } from "./i18n.ts";
import { followsChecks, isApt, type Device } from "./profiles.ts";
import type { Report } from "./inventory.ts";

/** Packages the checks need while their results are missing. */
export function checkPackages(d: Device) {
  const system = d.system;
  if (!d.paired || d.last_seen == null || !system || system.security?.status === "partial") return [];
  if (isApt(d.platform)) return ["python3-apt"];
  if (d.platform !== "arch") return [];
  return [
    ...(system.vulnerable_packages == null ? ["arch-audit"] : []),
    ...(system.pending_updates == null ? ["pacman-contrib", "fakeroot"] : []),
  ];
}

export function missingTools(d: Device, report: Report) {
  if (!report.inventory || report.last_seen !== d.last_seen) return null;
  const packages = new Set(report.inventory.flatMap(p => {
    if (isApt(d.platform)) return p.source === "apt" ? [p.name.split(":")[0]] : [];
    return p.source === "pacman" || p.source === "foreign" ? [p.name] : [];
  }));
  return checkPackages(d).filter(name => !packages.has(name));
}

export function agentStatus(d: Device, revision: number) {
  const notes: string[] = [];
  const checkTools = checkPackages(d).length > 0;
  const result = (label: string, tone = "amber") => ({ label, tone, notes, checkTools });
  if (!d.paired) return result(t("Sparuj urządzenie", "Pair device"));
  if (d.last_seen == null) {
    notes.push(t("Uruchom pierwszą synchronizację na urządzeniu.", "Run the first sync on the device."));
    return result(t("Czekam na pierwszy raport", "Awaiting first report"), "muted");
  }
  const windows = d.platform === "windows";
  const system = d.system;
  const scan = system?.security?.status;
  const offline = d.connection === "offline";
  const failed = d.update_status === "blocked" || d.update_status === "failed";
  if (offline) notes.push(windows
    ? t("Sprawdź harmonogram agenta i połączenie z serwerem.", "Check the agent schedule and server connection.")
    : t("Sprawdź packmesh-agent.timer i połączenie z serwerem.", "Check packmesh-agent.timer and the server connection."));
  if (failed) notes.push(t("Sprawdź wynik aktualizacji w historii operacji.", "Review the update in operation history."));
  if (d.revision !== revision) notes.push(t(`Agent nie potwierdził profilu #${revision}.`, `Profile #${revision} not yet confirmed.`));
  if (!system) {
    notes.push(windows ? t("Brak raportu systemu. Sprawdź wersję agenta.", "No system report. Check the agent version.")
      : t("Brak raportu systemu. Sprawdź w packmesh-agent: [2] Raport systemu.", "No system report. Check packmesh-agent: [2] System report."));
  } else if (scan === "disabled" && !windows) {
    notes.push(followsChecks(d.agent_version)
      ? t("Włącz kontrolę bezpieczeństwa w ustawieniach urządzenia albo jego grupy.",
        "Turn on security checks in the settings of the device or its group.")
      : t("Zaktualizuj agenta do wersji 0.13.1, aby włączać kontrolę bezpieczeństwa z panelu. Na urządzeniu włączysz ją w packmesh-agent: [3] Stan aktualizacji.",
        "Update the agent to 0.13.1 to turn on security checks from the dashboard. On the device, use packmesh-agent: [3] Update status."));
    if (d.platform === "arch") notes.push(t("Kontrola korzysta z sieci przy każdej synchronizacji.", "Checks use the network on every sync."));
  } else if (scan === "disabled_locally") {
    notes.push(t("Panel włącza kontrolę, ale wyłączono ją na urządzeniu i ten wybór ma pierwszeństwo. Aby go cofnąć, wybierz tam w aplikacji PackMesh „Kontrola według ustawień panelu”.",
      "The dashboard turns on checks, but they are off on the device and that choice takes precedence. To undo it, choose “Use the dashboard setting for checks” in the PackMesh app there."));
    notes.push(t("Bez pulpitu: packmesh-agent configure health panel", "Without a desktop: packmesh-agent configure health panel"));
  } else if (scan === "error" || scan === "unsupported") {
    notes.push(windows ? t("Sprawdź dostęp do lokalnych danych Windows Update.", "Check access to local Windows Update data.")
      : isApt(d.platform) ? t("Sprawdź python3-apt i lokalny indeks APT.", "Check python3-apt and the local APT index.")
      : t("Sprawdź działanie arch-audit i dostęp do Arch Security Tracker.", "Check arch-audit and connectivity to Arch Security Tracker."));
  } else if (scan !== "partial" && system.vulnerable_packages == null) {
    notes.push(t("Brak danych o bezpieczeństwie. Sprawdź wersję agenta i ustawienia raportowania.",
      "No security data. Check agent version and reporting settings."));
  }
  if (d.platform === "arch" && system && system.pending_updates == null && scan !== "disabled" && scan !== "disabled_locally") {
    notes.push(t("Brak liczby aktualizacji. Sprawdź checkupdates.", "Update count unavailable. Check checkupdates."));
  }
  if (offline) return result(t("Brak kontaktu", "No contact"));
  if (failed) return result(t("Problem z aktualizacją", "Update issue"));
  if (scan === "disabled") return result(t("Kontrole wyłączone", "Checks disabled"));
  if (scan === "disabled_locally") return result(t("Kontrole wyłączone na urządzeniu", "Checks off on the device"));
  if (scan === "error") return result(t("Błąd kontroli", "Check failed"));
  if (scan === "unsupported") return result(t("Kontrola niedostępna", "Check unavailable"));
  if (notes.length) return result(t("Sprawdź raport", "Review report"));
  if (scan === "partial" && system?.vulnerable_packages == null) notes.push(t("Tylko poprawki z lokalnych danych dostawcy, nie pełny audyt CVE.",
    "Vendor patches from local data only, not a full CVE audit."));
  return result(t("Raportuje", "Reporting"), "mint");
}
