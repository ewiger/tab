import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type DependencyList,
  type ReactNode,
} from "react";
import type { TabClient } from "../api/client";
import type { Health, Person } from "../api/types";

export type Dialog = "settings" | "shortcuts" | null;
export type Theme = "light" | "dark";

export type ServerState = { state: "checking" } | { state: "up"; health: Health } | { state: "down"; reason: string };

interface AppState {
  client: TabClient;
  person: Person | null;
  server: ServerState;
  /** Bumped after every write, so every view reads again. */
  revision: number;
  changed: () => void;
  dialog: Dialog;
  setDialog: (dialog: Dialog) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

const AppContext = createContext<AppState | null>(null);

function initialTheme(): Theme {
  try {
    return window.localStorage.getItem("tab.theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function AppProvider({ client, children }: { client: TabClient; children: ReactNode }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [server, setServer] = useState<ServerState>({ state: "checking" });
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [theme, setThemeState] = useState<Theme>(initialTheme);

  useEffect(() => {
    let live = true;
    client.person().then(
      (p) => live && setPerson(p),
      () => live && setPerson(null),
    );
    client.health().then(
      (health) => live && setServer({ state: "up", health }),
      (error: unknown) => live && setServer({ state: "down", reason: String(error) }),
    );
    return () => {
      live = false;
    };
  }, [client]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const changed = useCallback(() => setRevision((r) => r + 1), []);
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    try {
      window.localStorage.setItem("tab.theme", t);
    } catch {
      // A browser without storage keeps the theme for this visit only.
    }
  }, []);

  const value = useMemo(
    () => ({ client, person, server, revision, changed, dialog, setDialog, theme, setTheme }),
    [client, person, server, revision, changed, dialog, theme, setTheme],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const app = useContext(AppContext);
  if (app === null) throw new Error("useApp outside AppProvider");
  return app;
}

export type Async<T> = { state: "loading" } | { state: "ok"; value: T } | { state: "error"; error: string };

/**
 * Runs `load` with the client, again whenever `deps` change or a write
 * happens anywhere in the app. Keeps the last value while reloading.
 */
export function useAsync<T>(load: (client: TabClient) => Promise<T>, deps: DependencyList): Async<T> {
  const { client, revision } = useApp();
  const [result, setResult] = useState<Async<T>>({ state: "loading" });

  useEffect(() => {
    let live = true;
    load(client).then(
      (value) => live && setResult({ state: "ok", value }),
      (error: unknown) => live && setResult({ state: "error", error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
    // `load` is a fresh closure every render; `deps` says when it changes.
  }, [client, revision, ...deps]);

  return result;
}
