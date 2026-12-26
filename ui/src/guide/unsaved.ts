// Text a person has typed on a screen and not saved.
//
// Found on the page itself, so that every form of every screen counts without
// having to say so: a field is unsaved while it is there and holds something
// other than what it held when the person came to it. A form that saves or
// cancels closes or empties its field, which settles it.

type Field = HTMLInputElement | HTMLTextAreaElement;

function fieldOf(target: EventTarget | null): Field | null {
  if (target instanceof HTMLTextAreaElement) return target;
  return target instanceof HTMLInputElement && target.type === "text" ? target : null;
}

export interface Unsaved {
  /** The first unsaved field on the page, or null. */
  field(): Field | null;
  stop(): void;
}

/** Watches every field of the page except those inside `[data-guide]`, which stay when the screen changes, and `[data-editor]`, which saves by itself. */
export function watchUnsaved(): Unsaved {
  const before = new Map<Field, string>();
  const onFocus = (e: FocusEvent) => {
    const field = fieldOf(e.target);
    if (field === null || field.closest("[data-guide], [data-editor]") !== null || before.has(field)) return;
    before.set(field, field.value);
  };
  document.addEventListener("focusin", onFocus);
  return {
    field() {
      for (const [field, value] of before) {
        if (!field.isConnected) before.delete(field);
        else if (field.value !== value && field.value.trim() !== "") return field;
      }
      return null;
    },
    stop: () => document.removeEventListener("focusin", onFocus),
  };
}

export function fieldName(field: Field): string {
  const label = field.getAttribute("aria-label") ?? field.closest("label")?.querySelector(".field__label")?.textContent ?? field.labels?.[0]?.textContent;
  return (label ?? "a field").trim();
}
