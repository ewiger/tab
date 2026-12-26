// Colours for the languages this project uses. The library has packages for all but TOML
// and cards; a grammar is fetched when a file needs it.
import "@codingame/monaco-vscode-css-default-extension";
import "@codingame/monaco-vscode-json-default-extension";
import "@codingame/monaco-vscode-markdown-basics-default-extension";
import "@codingame/monaco-vscode-rust-default-extension";
import "@codingame/monaco-vscode-typescript-basics-default-extension";
import "@codingame/monaco-vscode-yaml-default-extension"; // the head of a card
import { ExtensionHostKind, registerExtension } from "@codingame/monaco-vscode-api/extensions";
import toml from "./grammars/toml.tmLanguage.json?url";

// Unchanged from the HyperMarkDown extension 0.9.1 (MIT; the D2 grammar BSD 3-Clause), with their licences beside them.
// TOML's is from the package tm-grammars 1.34.3 (MIT).
const cards = import.meta.glob<string>(["./grammars/*.json", "!./grammars/toml.tmLanguage.json"], { query: "?url", import: "default", eager: true });
const ids = ["hmd", "hql", "d2", "len"], embedded = { hql: "hql", d2: "d2", len: "len", css: "css", json: "json", jsonc: "jsonc", yaml: "yaml", rust: "rust", typescript: "typescript", typescriptreact: "typescriptreact", markdown: "markdown" };
const hmd = registerExtension({
  name: "hmd-colours", publisher: "tab", version: "0.0.1", engines: { vscode: "*" },
  contributes: {
    languages: ids.map((id) => ({ id, extensions: [`.${id}`], configuration: id === "hmd" ? "./language-configuration.json" : `./${id}.language-configuration.json` })),
    grammars: [
      ...ids.map((id) => ({ language: id, scopeName: `source.${id}`, path: `./${id}.tmLanguage.json`, ...(id === "hmd" ? { embeddedLanguages: Object.fromEntries(Object.entries(embedded).map(([k, v]) => [`meta.embedded.block.${k}`, v])) } : {}) })),
      { scopeName: "source.hmd.fences", path: "./hmd-fences.tmLanguage.json" },
    ],
    // The language server tells apart references that resolve and those that do not.
    semanticTokenScopes: [{ language: "hmd", scopes: { class: ["entity.name.reference.hmd"], property: ["entity.other.attribute-name.fragment.hmd"], string: ["string.other.link.title.hmd"], "class.unresolved": ["invalid.illegal.reference.unresolved.hmd"], "class.ambiguous": ["invalid.illegal.reference.ambiguous.hmd"], "class.outside": ["invalid.illegal.reference.outside.hmd"] } }],
    configurationDefaults: { "[hmd]": { "editor.semanticHighlighting.enabled": true } },
  },
}, ExtensionHostKind.LocalProcess, { system: true });
for (const [path, url] of Object.entries(cards)) hmd.registerFileUrl(path.replace("./grammars/", "./"), new URL(url, location.href).href);

const tomlFiles = registerExtension({
  name: "toml-colours", publisher: "tab", version: "0.0.1", engines: { vscode: "*" },
  contributes: { languages: [{ id: "toml", extensions: [".toml"], filenames: ["Cargo.lock"], configuration: "./language.json" }], grammars: [{ language: "toml", scopeName: "source.toml", path: "./toml.json" }] },
}, ExtensionHostKind.LocalProcess, { system: true });
tomlFiles.registerFileUrl("./toml.json", new URL(toml, location.href).href);
tomlFiles.registerFileUrl("./language.json", `data:application/json,${encodeURIComponent(JSON.stringify({ comments: { lineComment: "#" }, brackets: [["[", "]"], ["{", "}"]] }))}`);
