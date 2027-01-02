import { t, locale } from "./i18n.ts";
import type { Change, Report } from "./inventory";
import { upgradesWindows, type ConfigAction, type Device, type Fleet, type Operation, type Profiles } from "./profiles.ts";
export type Rollout = {
  id: number; device: string; starts: number; ends: number; snapshot: number | null;
  status: "pending" | "running" | "failed" | "success" | "expired" | "canceled";
};
export type McpScope = "diagnose" | "sync" | "profiles" | "mode";
export type McpToken = { id: number; name: string; scopes: McpScope[]; expires_at: number; last_used: number | null };
export type OperationFilter = { device?: string; kind?: string; status?: string; routine?: boolean };
export type FoundPackage = {
  device: string; source: string; name: string; version: string; update: string | null; vulnerable: boolean; dependency: boolean;
};
export type Found = { packages: FoundPackage[]; more: boolean };
export type Problem = { summary: string; details: string; count: number; first_at: number; last_at: number; current: boolean };
export type ConfigDraft = { files: Record<string, string>; skipped?: string[]; at: number };
export class Conflict extends Error {}
export function api(onUnauthorized?: () => void) {
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await fetch(path, {
      method,
      headers: {
        "X-PackMesh": "1",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: JSON.stringify(body),
      credentials: "same-origin",
      // Preserve Origin for CSRF checks without relaxing the OIDC callback policy.
      referrerPolicy: "same-origin",
      cache: "no-store",
      redirect: "error",
      mode: "same-origin",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 409)
      throw new Conflict(t("api.revisionConflictRefreshThePage"));
    if (response.status === 401) {
      onUnauthorized?.();
      throw Error(t("api.sessionExpired"));
    }
    if (response.status === 412)
      throw Error(t("api.theScheduleDoesNotOverlap"));
    if (response.status === 403) throw Error(t("api.accessDenied"));
    if (!response.ok) {
      const hint = response.status === 400 || response.status === 422
        ? t("api.checkNamesPackageSyntaxAnd")
        : t("api.refreshThePageAndTry");
      throw Error(`${t("api.requestFailed")} (${response.status}). ${hint}`);
    }
    return response.status === 204 ? (undefined as T) : response.json();
  }
  return {
    schedule: (body: {starts: number; ends: number; devices: string[]}) =>
      request<Pick<Rollout, "id" | "device">[]>("/v1/admin/rollouts", "POST", body),
    rollouts: () => request<Rollout[]>("/v1/admin/rollouts"),
    cancelRollout: ({ id, device }: Pick<Rollout, "id" | "device">) =>
      request<void>(`/v1/admin/rollouts/${id}/${encodeURIComponent(device)}`, "DELETE"),
    logout: () => request<void>("/auth/logout", "POST"),
    state: () => request<Fleet>("/v1/admin/state"),
    catalog: (q: string, source?: CatalogSource) => request<Catalog>(
      `/v1/admin/catalog?q=${encodeURIComponent(q)}${source ? `&source=${encodeURIComponent(source)}` : ""}`,
    ),
    packages: (q: string, updates = false) => request<Found>(`/v1/admin/packages?q=${encodeURIComponent(q)}${updates ? "&updates=true" : ""}`),
    operations: ({ device, kind, status, routine }: OperationFilter, before?: number) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries({ device, kind, status, routine, before }))
        if (value) query.set(key, String(value));
      return request<Operation[]>(`/v1/admin/operations?${query}`);
    },
    mcpTokens: () => request<McpToken[]>("/v1/admin/mcp-tokens"),
    createMcpToken: (body: { name: string; scopes: McpScope[]; days: number }) =>
      request<{ token: string }>("/v1/admin/mcp-tokens", "POST", body),
    revokeMcpToken: (id: number) => request<void>(`/v1/admin/mcp-tokens/${id}`, "DELETE"),
    testNotification: () => request<void>("/v1/admin/notifications/test", "POST"),
    revision: (id: number) => request<Profiles>(`/v1/admin/revisions/${id}`),
    publish: (revision: number, profiles: Profiles) =>
      request<{ revision: number }>("/v1/admin/profiles", "PUT", {
        revision,
        profiles,
      }),
    inventory: (name: string) =>
      request<Report>(
        `/v1/admin/devices/${encodeURIComponent(name)}/inventory`,
      ),
    changes: (name: string, before?: number) =>
      request<Change[]>(
        `/v1/admin/devices/${encodeURIComponent(name)}/changes${before === undefined ? "" : `?before=${before}`}`,
      ),
    problems: (name: string) => request<Problem[]>(`/v1/admin/devices/${encodeURIComponent(name)}/problems`),
    configDrafts: (name: string) => request<Record<string, ConfigDraft>>(`/v1/admin/devices/${encodeURIComponent(name)}/configs`),
    requestConfig: (name: string, app: string, action: ConfigAction) =>
      request<void>(`/v1/admin/devices/${encodeURIComponent(name)}/config-requests/${encodeURIComponent(app)}`, "POST", { action }),
    cancelConfigRequest: (name: string, app: string) =>
      request<void>(`/v1/admin/devices/${encodeURIComponent(name)}/config-requests/${encodeURIComponent(app)}`, "DELETE"),
    rejectConfig: (name: string, app: string) =>
      request<void>(`/v1/admin/devices/${encodeURIComponent(name)}/configs/${encodeURIComponent(app)}`, "DELETE"),
    remove: (device: string, { name, source, version }: import("./inventory").Installed) => request<number>(`/v1/admin/devices/${encodeURIComponent(device)}/remove`, "POST", { name, source, version }),
    removeMany: (device: string, items: import("./inventory").Installed[]) => request<number>(`/v1/admin/devices/${encodeURIComponent(device)}/removals`, "POST",
      items.map(({ name, source, version }) => ({ name, source, version }))),
    sync: (name: string) =>
      request<number>(`/v1/admin/devices/${encodeURIComponent(name)}/sync`, "POST"),
    pair: (name: string) =>
      request<{ code: string }>(
        `/v1/admin/devices/${encodeURIComponent(name)}/pair`,
        "POST",
      ),
    revoke: (name: string) =>
      request<void>(`/v1/admin/devices/${encodeURIComponent(name)}`, "DELETE"),
  };
}

export type CatalogItem = { id: string; source: string; version: string | null; verified?: boolean | null };
export type CatalogSource = "arch" | "flathub" | "aur" | "debian" | "ubuntu" | "winget" | "choco";
export type Catalog = Record<CatalogSource, CatalogItem[] | null>;
type Period = { starts: number; ends: number };

export function rolloutBlock(d: Device, profiles: Profiles, now: number, key?: string | null) {
  if (!d.paired) return t("api.deviceNotPaired");
  if (profiles.devices[d.name]?.mode !== "auto") return t("api.autoModeRequired");
  if (d.next_window === null) return t("api.groupWindowsHaveNoTime");
  // Any program of the paired Windows account may install packages, so there is no separate approval.
  if (d.platform === "windows")
    return upgradesWindows(d.agent_version) ? undefined : t("api.requiresAgent0200");
  const w = d.maintenance;
  if (w === undefined) return t("api.unknownMaintenanceWindowCheckThe");
  if (!w) return t("api.onTheDeviceEnableCentral");
  if ("public_key" in w) {
    if (!key || key.toLowerCase() !== w.public_key.toLowerCase() || w.device !== d.name)
      return t("api.checkTheServerKeyAnd");
    return;
  }
  if (!Number.isSafeInteger(w.starts) || !Number.isSafeInteger(w.ends) ||
      w.starts < 0 || w.ends <= w.starts || w.ends > 8640000000000)
    return t("api.invalidMaintenanceWindow");
  if (w.ends <= now) return t("api.maintenanceWindowExpired");
}

// Reported windows are a preflight check only. The installer enforces local policy.
export function rolloutPlan(fleet: Fleet, devices: string[], now: number, period?: Period) {
  if (!devices.length || devices.length > 256 || new Set(devices).size !== devices.length)
    throw Error(t("api.select1To256Distinct"));
  const starts = period ? period.starts : now;
  let ends = period ? period.ends : now + 86400;
  if (!Number.isSafeInteger(starts) || !Number.isSafeInteger(ends) || starts < now ||
      ends <= starts || ends - starts > 86400)
    throw Error(t("api.chooseAFutureMaintenanceWindow"));
  for (const name of devices) {
    const d = fleet.devices.find((item) => item.name === name);
    if (!d) throw Error(`${t("common.deviceNotFound")}: ${name}`);
    const reason = rolloutBlock(d, fleet.profiles, now, fleet.rollout_key);
    const w = d.maintenance;
    if (reason) throw Error(`${name}: ${reason}`);
    if (!w || "public_key" in w) continue;
    if (starts < w.starts || (period && ends > w.ends))
      throw Error(`${name}: ${t("api.outsideTheLocalMaintenanceWindow")}`);
    ends = Math.min(ends, w.ends);
  }
  // Check the next occurrence only. The server knows later ones and has the final say.
  for (const { name, next_window: next } of fleet.devices)
    if (next && devices.includes(name) && ends <= next[0])
      throw Error(`${name}: ${t("api.theScheduleEndsBeforeThe")} (${new Date(next[0] * 1000).toLocaleString(locale())}).`);
  return { devices, starts, ends };
}
