declare module "#monaco-lsp" {
  export class MonacoLspClient { constructor(transport: unknown); }
  export class WebSocketTransport { static fromWebSocket(socket: unknown): unknown; }
}
declare module "monaco-editor/languages/definitions/typescript/typescript" {
  import type { languages } from "monaco-editor/editor/editor.api";
  export const language: languages.IMonarchLanguage; export const conf: languages.LanguageConfiguration;
}
declare module "monaco-editor/languages/definitions/markdown/markdown" {
  import type { languages } from "monaco-editor/editor/editor.api";
  export const language: languages.IMonarchLanguage; export const conf: languages.LanguageConfiguration;
}
declare module "*.css";
