import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "./api";
import { App } from "./App";
import "./styles.css";
import "./guide/guide.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no #root element");
}

createRoot(root).render(
  <StrictMode>
    <App client={createClient()} />
  </StrictMode>,
);
