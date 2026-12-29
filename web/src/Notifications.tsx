import { useState } from "react";
import type { api } from "./api";
import { t } from "./i18n.ts";

export function Notifications({ enabled, client }: { enabled?: boolean; client: ReturnType<typeof api> }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  async function test() {
    setBusy(true);
    setResult(undefined);
    try {
      await client.testNotification();
      setResult({ ok: true, text: t("notifications.sentCheckYourPhone") });
    } catch {
      setResult({ ok: false, text: t("notifications.theServerCouldNotSend") });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h2 id="title">{t("common.notificationsNtfy")}</h2>
      {enabled
        ? <p>{t("notifications.onTheServerChecksEvery")}</p>
        : <p className="amber">{t("notifications.offSetPackmeshNtfyUrl")}</p>}
      <ul>
        <li>{t("notifications.aDeviceInTheServer")}</li>
        <li>{t("notifications.theSameAgentProblemOccurred")}</li>
        <li>{t("notifications.thereIsANewCritical")}</li>
        <li>{t("notifications.agentUpdatesStoppedAtThe")}</li>
        <li>{t("notifications.aScheduledSystemUpgradeFailed")}</li>
      </ul>
      <p>{t("notifications.messagesContainTheDeviceName")}</p>
      {enabled && <button className="primary" disabled={busy} onClick={() => void test()}>{t("notifications.sendATest")}</button>}
      {result && <p role={result.ok ? "status" : "alert"}>{result.text}</p>}
    </>
  );
}
