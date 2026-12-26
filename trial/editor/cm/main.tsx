import { createRoot } from "react-dom/client";
import { Shell } from "../src/Shell";
import { createCodeMirror } from "../src/codemirror";
createRoot(document.getElementById("root")!).render(<Shell create={createCodeMirror} name="CodeMirror 6" />);
