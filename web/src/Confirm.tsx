import { useEffect, useRef, useState } from "react";
import { t } from "./i18n.ts";

type Question = { text: string; action: string; danger: boolean; resolve: (confirmed: boolean) => void };
let show: ((question: Question) => void) | undefined;

/** Ask in the app instead of a browser alert. Resolves to false when dismissed. `danger` marks an action that removes something. */
export function ask(text: string, action: string, danger = false) {
  return new Promise<boolean>(resolve => show ? show({ text, action, danger, resolve }) : resolve(false));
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
      onCancel={e => { e.preventDefault(); answer(false); }}
      onClose={e => { if (!e.currentTarget.open) answer(false); }}>
      <p id="confirm-text">{question.text}</p>
      <div className="row">
        <button type="button" className="outline" onClick={() => answer(false)}>{t("common.cancel")}</button>
        <button type="button" className={question.danger ? "destructive" : "primary"} onClick={() => answer(true)}>{question.action}</button>
      </div>
    </dialog>
  );
}
