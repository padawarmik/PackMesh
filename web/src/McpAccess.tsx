import { ask } from "./Confirm";
import { useEffect, useState } from "react";
import { Conflict, type api, type McpToken } from "./api";
import { CopyCommand } from "./CopyCommand";
import { ago } from "./Devices";
import { locale, t } from "./i18n.ts";

/** Tokens that let AI agents read or change the fleet over MCP. */
export function McpAccess({ client }: { client: ReturnType<typeof api> }) {
  const [tokens, setTokens] = useState<McpToken[]>();
  const [created, setCreated] = useState<{ name: string; token: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action?: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action?.();
      setTokens(await client.mcpTokens());
    } catch (e) {
      setError(e instanceof Conflict
        ? t("Token o tej nazwie już istnieje.", "A token with this name already exists.")
        : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void run(); }, [client]);
  const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(locale());
  return (
    <fieldset disabled={busy}>
      <h2 id="title">{t("Agenci AI (MCP)", "AI agents (MCP)")}</h2>
      <p>{t(
        "Agent łączy się z tym adresem przez MCP (Streamable HTTP) i wysyła token w nagłówku Authorization: Bearer.",
        "An agent connects to this address over MCP (Streamable HTTP) and sends its token in the Authorization: Bearer header.",
      )}</p>
      <CopyCommand command={`${window.location.origin}/mcp`} label={t("Kopiuj adres", "Copy address")} />
      {created && (
        <div role="status">
          <p>{t(`Token „${created.name}”. Skopiuj go teraz, nie pokażę go ponownie.`, `Token "${created.name}". Copy it now, it will not be shown again.`)}</p>
          <CopyCommand key={created.token} command={created.token} label={t("Kopiuj token", "Copy token")} />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {tokens?.length === 0 && <p>{t("Brak tokenów.", "No tokens.")}</p>}
      {tokens?.map(token => (
        <div className="row token" key={token.id}>
          <div className="grow">
            <strong>{token.name}</strong>
            <small>
              {token.expires_at * 1000 <= Date.now() ? t("Wygasł", "Expired") : t("Ważny do", "Valid until")} {date(token.expires_at)}
              {" · "}{token.last_used ? `${t("Użyty:", "Used:")} ${ago(token.last_used)}` : t("Nieużywany", "Never used")}
            </small>
          </div>
          <span className={`pill ${token.write ? "amber" : "muted"}`}>{token.write ? t("Zapis", "Write") : t("Odczyt", "Read")}</span>
          <button className="danger" aria-label={t(`Unieważnij ${token.name}`, `Revoke ${token.name}`)} onClick={async () => {
            if (await ask(t(`Unieważnić token ${token.name}? Agent straci dostęp od razu.`, `Revoke token ${token.name}? The agent loses access immediately.`), t("Unieważnij", "Revoke")))
              void run(async () => {
                await client.revokeMcpToken(token.id);
                if (created?.name === token.name) setCreated(undefined);
              });
          }}>{t("Unieważnij", "Revoke")}</button>
        </div>
      ))}
      <h3>{t("Nowy token", "New token")}</h3>
      <form onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        const name = String(data.get("name"));
        void run(async () => {
          const { token } = await client.createMcpToken({ name, write: data.get("access") === "write", days: Number(data.get("days")) });
          setCreated({ name, token });
          form.reset();
        });
      }}>
        <label>{t("Nazwa agenta", "Agent name")}
          <input name="name" required maxLength={64} pattern="[A-Za-z0-9_\-]+" placeholder="claude"
            title={t("Litery bez polskich znaków, cyfry, - i _", "Letters, digits, - and _")} />
        </label>
        <label>{t("Uprawnienia", "Access")}
          <select name="access">
            <option value="read">{t("Odczyt", "Read")}</option>
            <option value="write">{t("Odczyt i zapis", "Read and write")}</option>
          </select>
        </label>
        <label>{t("Ważność", "Validity")}
          <select name="days" defaultValue="90">
            {[30, 90, 365].map(days => <option key={days} value={days}>{days} {t("dni", "days")}</option>)}
          </select>
        </label>
        <p>{t(
          "Odczyt obejmuje całą flotę, bez treści plików. Zapis pozwala publikować profile i zlecać synchronizację. Urządzenia w trybie Auto zainstalują dodane pakiety bez pytania.",
          "Read covers the whole fleet, without file contents. Write can publish profiles and request syncs. Devices in Auto mode install added packages without asking.",
        )}</p>
        <button className="primary">{t("Utwórz token", "Create token")}</button>
      </form>
    </fieldset>
  );
}
