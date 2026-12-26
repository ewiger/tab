// Tab's shell with a plain text field for an editor: what the other sizes include before any editor.
import { createRoot } from "react-dom/client";
import type { CreateEditor } from "../src/adapter";
import { Shell } from "../src/Shell";
const create: CreateEditor = (element) => {
  const field = document.createElement("textarea"), texts = new Map<string, string>(); field.className = "plain"; element.append(field);
  return { open: (path, text) => { texts.set(path, text); field.value = text; }, close: (path) => { texts.delete(path); }, text: (path) => texts.get(path) ?? null, reload: (path, text) => { texts.set(path, text); field.value = text; }, review() {}, endReview() {}, dispose: () => field.remove() };
};
createRoot(document.getElementById("root")!).render(<Shell create={create} name="Shell alone" />);
