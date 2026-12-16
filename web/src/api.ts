import type { Report } from "./inventory";
import type { Fleet, Profiles } from "./profiles";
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
