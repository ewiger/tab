/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `http` reads the local server; anything else reads the fixtures. */
  readonly VITE_TAB_CLIENT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
