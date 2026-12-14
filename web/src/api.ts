import type { Fleet, Profiles } from "./profiles";
export class Conflict extends Error {}
export function api(token: string) {
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await fetch("/v1/admin/" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      mode: "same-origin",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 409)
      throw new Conflict("Revision conflict. Refresh and retry.");
    if ([401, 403].includes(response.status))
      throw Error("Access denied. Check your admin token.");
    if (!response.ok)
      throw Error(
        `Request failed (${response.status}). ${response.status === 400 || response.status === 422 ? "Check names, package syntax and file IDs." : "Refresh and try again."}`,
      );
    return response.status === 204 ? (undefined as T) : response.json();
  }
  return {
    state: () => request<Fleet>("state"),
    revision: (id: number) => request<Profiles>(`revisions/${id}`),
    publish: (revision: number, profiles: Profiles) =>
      request<{ revision: number }>("profiles", "PUT", { revision, profiles }),
    pair: (name: string) =>
      request<{ code: string }>(
        `devices/${encodeURIComponent(name)}/pair`,
        "POST",
      ),
    revoke: (name: string) =>
      request<void>(`devices/${encodeURIComponent(name)}`, "DELETE"),
  };
}
