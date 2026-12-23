import { useState } from "react";
import { t } from "./i18n.ts";

export function CopyCommand({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState<boolean>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <>
      <code className="apply-command">{command}</code>
      <button className="outline" onClick={copy}>
        {copied ? t("Skopiowano", "Copied") : label}
      </button>
      {copied === false && (
        <p role="status">
          {t(
            "Zaznacz i skopiuj polecenie ręcznie.",
            "Select and copy the command manually.",
          )}
        </p>
      )}
    </>
  );
}
