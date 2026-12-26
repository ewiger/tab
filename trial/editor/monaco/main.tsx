import { createRoot } from "react-dom/client";
import { Shell } from "../src/Shell";
import { createMonaco } from "../src/monaco";
createRoot(document.getElementById("root")!).render(<Shell create={createMonaco} name="Monaco" />);
