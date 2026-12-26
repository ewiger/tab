import { createRoot } from "react-dom/client";
import { Shell } from "../../src/Shell";
import { createThird, start } from "./editor";
await start();
createRoot(document.getElementById("root")!).render(<Shell create={createThird} name="VS Code's client, Tab's shell" />);
