import type * as monacoApi from "monaco-editor/editor/editor.api";
import { replacement } from "./api";

type Monaco = typeof monacoApi;
type Model = monacoApi.editor.ITextModel;

/** Monaco's diff with Accept and Reject at each change. Returns what ends it early. */
export function review(monaco: Monaco, element: HTMLElement, language: string, path: string, base: string, proposed: string, undecided: "keep" | "drop", done: (text: string) => void): () => void {
  const original = monaco.editor.createModel(base, language, monaco.Uri.parse(`review:/base/${path}`));
  const modified = monaco.editor.createModel(proposed, language, monaco.Uri.parse(`review:/proposed/${path}`));
  const diff = monaco.editor.createDiffEditor(element, { automaticLayout: true, theme: "vs-dark", fontSize: 13, originalEditable: false, renderSideBySide: true, hideUnchangedRegions: { enabled: true } });
  diff.setModel({ original, modified });
  const right = diff.getModifiedEditor();
  let buttons: { line: number; node: HTMLElement }[] = [];
  const place = () => { for (const b of buttons) b.node.style.top = `${right.getTopForLineNumber(b.line) - right.getScrollTop()}px`; };
  // Monaco can revert a change, and has no notion of accepting one: copying it to the other side is ours.
  const copy = (from: Model, a: number, aEnd: number, to: Model, b: number, bEnd: number) => {
    const taken = aEnd === 0 ? [] : from.getLinesContent().slice(a - 1, aEnd), lines = to.getLinesContent();
    lines.splice(bEnd === 0 ? b : b - 1, bEnd === 0 ? 0 : bEnd - b + 1, ...taken);
    const r = replacement(to.getValue(), lines.join("\n"));
    to.pushEditOperations(null, [{ range: monaco.Range.fromPositions(to.getPositionAt(r.from), to.getPositionAt(r.to)), text: r.insert }], () => null);
  };
  const finish = () => { const text = (undecided === "keep" ? modified : original).getValue(); buttons.forEach((b) => b.node.remove()); diff.dispose(); original.dispose(); modified.dispose(); done(text); };
  let begun = false;
  diff.onDidUpdateDiff(() => {
    buttons.forEach((b) => b.node.remove()); buttons = [];
    const changes = diff.getLineChanges() ?? [];
    if (!changes.length && begun) { finish(); return; }
    begun ||= changes.length > 0;
    for (const c of changes) {
      const node = document.createElement("div"); node.className = "verdict";
      const button = (label: string, act: () => void) => { const b = document.createElement("button"); b.textContent = label; b.onclick = act; node.append(b); };
      button("Accept", () => copy(modified, c.modifiedStartLineNumber, c.modifiedEndLineNumber, original, c.originalStartLineNumber, c.originalEndLineNumber));
      button("Reject", () => copy(original, c.originalStartLineNumber, c.originalEndLineNumber, modified, c.modifiedStartLineNumber, c.modifiedEndLineNumber));
      element.append(node); buttons.push({ line: Math.max(1, c.modifiedStartLineNumber), node });
    }
    place();
  });
  right.onDidScrollChange(place);
  return finish;
}
