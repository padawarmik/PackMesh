import type { Report } from "./inventory";
import type { Device, Fleet, Profiles } from "./profiles";
export type Rollout = {
  id: number; starts: number; ends: number; final: boolean;
  waves: {wave: number; final: boolean; devices: {device: string; status: string; snapshot: number | null}[]}[];
};
export type RolloutSummary = Omit<Rollout, "waves"> & { count: number };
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
      throw new Conflict("Konflikt rewizji. Odśwież widok.");
    if (response.status === 401) {
      onUnauthorized?.();
      throw Error("Sesja wygasła.");
    }
    if (response.status === 403) throw Error("Brak uprawnień.");
    if (!response.ok)
      throw Error(
        `Błąd żądania (${response.status}). ${response.status === 400 || response.status === 422 ? "Sprawdź nazwy, składnię pakietów i identyfikatory plików." : "Odśwież i spróbuj ponownie."}`,
      );
    return response.status === 204 ? (undefined as T) : response.json();
  }
  return {
    schedule: (body: {starts: number; ends: number; devices: string[]}) =>
      request<{id: number}>("/v1/admin/rollouts", "POST", body),
    rollouts: () => request<RolloutSummary[]>("/v1/admin/rollouts"),
    rollout: (id: number) => request<Rollout>(`/v1/admin/rollouts/${id}`),
    logout: () => request<void>("/auth/logout", "POST"),
    state: () => request<Fleet>("/v1/admin/state"),
    catalog: (q: string) => request<Catalog>(`/v1/admin/catalog?q=${encodeURIComponent(q)}`),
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
export type Catalog = { arch: CatalogItem[] | null; flathub: CatalogItem[] | null };
type Period = { starts: number; ends: number };

export function rolloutBlock(d: Device, profiles: Profiles, now: number, key?: string | null) {
  if (!d.paired) return "Urządzenie niesparowane";
  if (profiles.devices[d.name]?.mode !== "auto") return "Wymagany tryb Auto";
  const w = d.maintenance;
  if (w === undefined) return "Nieznane okno — sprawdź wersję i raport agenta";
  if (!w) return "Na urządzeniu włącz zarządzanie centralne lub zatwierdź termin na pełną aktualizację systemu";
  if ("public_key" in w) {
    if (!key || key.toLowerCase() !== w.public_key.toLowerCase() || w.device !== d.name)
      return "Sprawdź klucz serwera i identyfikator urządzenia";
    return;
  }
  if (!Number.isSafeInteger(w.starts) || !Number.isSafeInteger(w.ends) ||
      w.starts < 0 || w.ends <= w.starts || w.ends > 8640000000000)
    return "Nieprawidłowe okno";
  if (w.ends <= now) return "Okno wygasło";
}

// Reported windows are a preflight check only. The installer enforces local policy.
export function rolloutPlan(fleet: Fleet, devices: string[], now: number, period?: Period) {
  if (!devices.length || devices.length > 256 || new Set(devices).size !== devices.length)
    throw Error("Wybierz od 1 do 256 różnych urządzeń.");
  const starts = period ? period.starts : now;
  let ends = period ? period.ends : now + 86400;
  if (!Number.isSafeInteger(starts) || !Number.isSafeInteger(ends) || starts < now ||
      ends <= starts || ends - starts > 86400)
    throw Error("Wybierz przyszłe okno o długości do 24 godzin.");
  for (const name of devices) {
    const d = fleet.devices.find((item) => item.name === name);
    if (!d) throw Error(`Nie znaleziono urządzenia: ${name}`);
    const reason = rolloutBlock(d, fleet.profiles, now, fleet.rollout_key);
    const w = d.maintenance;
    if (reason || !w) throw Error(`${name}: ${reason}`);
    if ("public_key" in w) continue;
    if (starts < w.starts || (period && ends > w.ends))
      throw Error(`${name}: termin poza lokalnym oknem serwisowym.`);
    ends = Math.min(ends, w.ends);
  }
  return { devices, starts, ends };
}