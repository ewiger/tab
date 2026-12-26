/** Whether a key pressed there is typing: in a field, or in the code editor, which is not one. */
export function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.closest("[data-editor]") !== null)
  );
}
