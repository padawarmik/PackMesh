import { ask } from "./Confirm";
import { useEffect, useState } from "react";
import { Conflict, type api, type McpScope, type McpToken } from "./api";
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
        ? t("mcpAccess.aTokenWithThisName")
        : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void run(); }, [client]);
  const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(locale());
  const scopes: [McpScope, string][] = [
    ["diagnose", t("mcpAccess.scopeDiagnose")],
    ["sync", t("mcpAccess.scopeSync")],
    ["profiles", t("mcpAccess.scopeProfiles")],
    ["mode", t("mcpAccess.scopeMode")],
  ];
  return (
    <fieldset disabled={busy}>
      <h2 id="title">{t("common.aiAgentsMcp")}</h2>
      <p>{t("mcpAccess.anAgentConnectsToThis")}</p>
      <CopyCommand command={`${window.location.origin}/mcp`} label={t("mcpAccess.copyAddress")} />
      {created && (
        <div role="status">
          <p>{t("mcpAccess.tokenCopyItNowIt", { name: created.name })}</p>
          <CopyCommand key={created.token} command={created.token} label={t("mcpAccess.copyToken")} />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {tokens?.length === 0 && <p>{t("mcpAccess.noTokens")}</p>}
      {tokens?.map(token => (
        <div className="row token" key={token.id}>
          <div className="grow">
            <strong>{token.name}</strong>
            <small>
              {token.expires_at * 1000 <= Date.now() ? t("mcpAccess.expired") : t("mcpAccess.validUntil")} {date(token.expires_at)}
              {" · "}{token.last_used ? `${t("mcpAccess.used")} ${ago(token.last_used)}` : t("mcpAccess.neverUsed")}
              {" · "}{scopes.filter(([scope]) => token.scopes.includes(scope)).map(([, label]) => label).join(", ") || t("mcpAccess.read")}
            </small>
          </div>
          <button className="danger" aria-label={t("mcpAccess.revokeToken", { name: token.name })} onClick={async () => {
            if (await ask(t("mcpAccess.revokeTokenTheAgentLoses", { name: token.name }), t("mcpAccess.revoke"), true))
              void run(async () => {
                await client.revokeMcpToken(token.id);
                if (created?.name === token.name) setCreated(undefined);
              });
          }}>{t("mcpAccess.revoke")}</button>
        </div>
      ))}
      <h3>{t("mcpAccess.newToken")}</h3>
      <form onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        const name = String(data.get("name"));
        void run(async () => {
          const { token } = await client.createMcpToken({ name, scopes: data.getAll("scopes") as McpScope[], days: Number(data.get("days")) });
          setCreated({ name, token });
          form.reset();
        });
      }}>
        <label>{t("mcpAccess.agentName")}
          <input name="name" required maxLength={64} pattern="[A-Za-z0-9_\-]+" placeholder="claude"
            title={t("mcpAccess.lettersDigitsAnd")} />
        </label>
        <label>{t("mcpAccess.validity")}
          <select name="days" defaultValue="90">
            {[30, 90, 365].map(days => <option key={days} value={days}>{days} {t("mcpAccess.days")}</option>)}
          </select>
        </label>
        <p>{t("mcpAccess.readCoversTheWholeFleet")}</p>
        {scopes.map(([scope, label]) => (
          <label key={scope}>
            <input type="checkbox" name="scopes" value={scope} /> {label}
          </label>
        ))}
        <button className="primary">{t("mcpAccess.createToken")}</button>
      </form>
    </fieldset>
  );
}
