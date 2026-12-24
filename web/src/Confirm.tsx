import { useEffect, useRef, useState } from "react";
import { t } from "./i18n.ts";

type Question = { text: string; action: string; resolve: (confirmed: boolean) => void };
let show: ((question: Question) => void) | undefined;

/** Ask in the app instead of a browser alert. Resolves to false when dismissed. */
export function ask(text: string, action: string) {
  return new Promise<boolean>(resolve => show ? show({ text, action, resolve }) : resolve(false));
}

/** Rendered once, outside the views, so a refresh cannot remove an open question. */
export function ConfirmHost() {
  const [question, setQuestion] = useState<Question>();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    show = setQuestion;
    return () => { show = undefined; };
  }, []);
  useEffect(() => {
    if (question) ref.current!.showModal();
  }, [question]);
  if (!question) return null;
  function answer(confirmed: boolean) {
    // Closing before unmounting returns focus to the button that asked.
    ref.current!.close();
    question!.resolve(confirmed);
    setQuestion(undefined);
  }
  return (
    <dialog ref={ref} className="confirm" role="alertdialog" aria-labelledby="confirm-text"
      onCancel={e => { e.preventDefault(); answer(false); }}>
      <p id="confirm-text">{question.text}</p>
      <div className="row">
        <button type="button" className="outline" onClick={() => answer(false)}>{t("Anuluj", "Cancel")}</button>
        <button type="button" className="primary" onClick={() => answer(true)}>{question.action}</button>
      </div>
    </dialog>
  );
}
