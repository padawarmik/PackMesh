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
  if (!d.paired) return result(t("agentStatus.pairDevice"));
  if (d.last_seen == null) {
    notes.push(t("agentStatus.runTheFirstSyncOn"));
    return result(t("agentStatus.awaitingFirstReport"), "muted");
  }
  const windows = d.platform === "windows";
  const system = d.system;
  const scan = system?.security?.status;
  const offline = d.connection === "offline";
  const failed = d.update_status === "blocked" || d.update_status === "failed";
  if (offline) notes.push(windows
    ? t("agentStatus.checkTheAgentScheduleAnd")
    : t("agentStatus.checkPackmeshAgentTimerAnd"));
  if (failed) notes.push(t("agentStatus.reviewTheUpdateInOperation"));
  if (d.revision !== revision) notes.push(t("agentStatus.profileNotYetConfirmed", { revision }));
  if (!system) {
    notes.push(windows ? t("agentStatus.noSystemReportCheckThe")
      : t("agentStatus.noSystemReportCheckPackmesh"));
  } else if (scan === "disabled" && !windows) {
    notes.push(followsChecks(d.agent_version)
      ? t("agentStatus.turnOnSecurityChecksIn")
      : t("agentStatus.updateTheAgentTo0"));
    if (d.platform === "arch") notes.push(t("agentStatus.checksUseTheNetworkOn"));
  } else if (scan === "disabled_locally") {
    notes.push(t("agentStatus.theDashboardTurnsOnChecks"));
    notes.push(t("agentStatus.withoutADesktopPackmeshAgent"));
  } else if (scan === "error" || scan === "unsupported") {
    notes.push(windows ? t("agentStatus.checkAccessToLocalWindows")
      : isApt(d.platform) ? t("agentStatus.checkPython3AptAndThe")
      : t("agentStatus.checkArchAuditAndConnectivity"));
  } else if (scan !== "partial" && system.vulnerable_packages == null) {
    notes.push(t("agentStatus.noSecurityDataCheckAgent"));
  }
  if (d.platform === "arch" && system && system.pending_updates == null && scan !== "disabled" && scan !== "disabled_locally") {
    notes.push(t("agentStatus.updateCountUnavailableCheckCheckupdates"));
  }
  if (offline) return result(t("common.noContact"));
  if (failed) return result(t("agentStatus.updateIssue"));
  if (scan === "disabled") return result(t("agentStatus.checksDisabled"));
  if (scan === "disabled_locally") return result(t("agentStatus.checksOffOnTheDevice"));
  if (scan === "error") return result(t("agentStatus.checkFailed"));
  if (scan === "unsupported") return result(t("agentStatus.checkUnavailable"));
  if (notes.length) return result(t("agentStatus.reviewReport"));
  if (scan === "partial" && system?.vulnerable_packages == null) notes.push(t("agentStatus.vendorPatchesFromLocalData"));
  return result(t("agentStatus.reporting"), "mint");
}
