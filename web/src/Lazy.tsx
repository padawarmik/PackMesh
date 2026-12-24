import { Component, Suspense, type ReactNode } from "react";
import { t } from "./i18n.ts";

/** Wraps views loaded on demand. After a deployment an open page may ask for files that are gone. */
export class Lazy extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div role="alert">
          <p>{t("Nie udało się wczytać widoku. Panel mógł zostać zaktualizowany.", "This view could not be loaded. The dashboard may have been updated.")}</p>
          <button type="button" className="outline" onClick={() => location.reload()}>{t("Wczytaj stronę ponownie", "Reload the page")}</button>
        </div>
      );
    return <Suspense fallback={<p role="status">{t("Wczytywanie…", "Loading…")}</p>}>{this.props.children}</Suspense>;
  }
}
