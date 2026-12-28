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
      setResult({ ok: true, text: t("Wysłano. Sprawdź telefon.", "Sent. Check your phone.") });
    } catch {
      setResult({ ok: false, text: t(
        "Serwer nie mógł wysłać wiadomości. Sprawdź adres, token i uprawnienia do tematu. Szczegóły są w logu serwera.",
        "The server could not send the message. Check the address, token and topic permissions. The server log has details.",
      ) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h2 id="title">{t("Powiadomienia (ntfy)", "Notifications (ntfy)")}</h2>
      {enabled
        ? <p>{t("Włączone. Serwer sprawdza stan co minutę i wysyła wiadomość, gdy coś się zmieni.", "On. The server checks every minute and sends a message when something changes.")}</p>
        : <p className="amber">{t(
          "Wyłączone. Ustaw na serwerze PACKMESH_NTFY_URL, a dla chronionego tematu także PACKMESH_NTFY_TOKEN.",
          "Off. Set PACKMESH_NTFY_URL on the server, and PACKMESH_NTFY_TOKEN for a protected topic.",
        )}</p>}
      <ul>
        <li>{t("Urządzenie z grupy server milczy od godziny. Inne mogą być wyłączone.", "A device in the server group is silent for an hour. Others may be off.")}</li>
        <li>{t("Ten sam problem agenta wystąpił co najmniej dwa razy.", "The same agent problem occurred at least twice.")}</li>
        <li>{t("Pojawiła się krytyczna luka (Arch, Windows, a na Ubuntu gdy jest poprawka).", "There is a new critical vulnerability (Arch, Windows, and Ubuntu once it has a fix).")}</li>
        <li>{t("Aktualizacja agentów stanęła na pierwszym urządzeniu.", "Agent updates stopped at the first device.")}</li>
        <li>{t("Zlecona aktualizacja systemu się nie udała.", "A scheduled system upgrade failed.")}</li>
      </ul>
      <p>{t(
        "Wiadomości są po angielsku. Zawierają nazwę urządzenia i krótki opis, bez wyniku instalatora.",
        "Messages contain the device name and a short description, without installer output.",
      )}</p>
      {enabled && <button className="primary" disabled={busy} onClick={() => void test()}>{t("Wyślij test", "Send a test")}</button>}
      {result && <p role={result.ok ? "status" : "alert"}>{result.text}</p>}
    </>
  );
}
