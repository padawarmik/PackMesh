import { useEffect, type RefObject } from "react";

const forms = new Map<HTMLFormElement, string>();

/** Named fields only. Read from the elements, because FormData skips disabled ones while publishing. */
export function fields(form: Pick<HTMLFormElement, "elements">) {
  return JSON.stringify(([...form.elements] as HTMLInputElement[]).filter(e => e.name)
    .map(e => [e.name, e.value, e.type === "checkbox" || e.type === "radio" ? e.checked : true]));
}

/** Remember the first state of a form, so that leaving it can ask about edits. */
export function useUnsaved(ref: RefObject<HTMLFormElement | null>) {
  useEffect(() => {
    const form = ref.current!;
    forms.set(form, fields(form));
    return () => { forms.delete(form); };
  }, [ref]);
}

/** Whether a form has unpublished edits, anywhere or only inside the given element. */
export function unsaved(inside?: Element | null) {
  return [...forms].some(([form, initial]) => (!inside || inside.contains(form)) && fields(form) !== initial);
}
