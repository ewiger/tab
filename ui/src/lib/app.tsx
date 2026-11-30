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
import { ApiError, errorMessage } from "../api/errors";
import type { Health } from "../api/types";

export type Dialog = "settings" | "shortcuts" | null;
export type Theme = "light" | "dark";

export type ServerState = { state: "checking" } | { state: "up"; health: Health } | { state: "down"; reason: string };

/** The person's name from Tab's settings: not read yet, set, unset, or unreadable. */
export type NameState = { state: "checking" } | { state: "set"; name: string } | { state: "unset" } | { state: "error"; error: string };

interface AppState {
  client: TabClient;
  /** The name the person writes feedback as, once it is known to be set. */
  person: string | null;
  name: NameState;
  server: ServerState;
  /** Asks the server for its health and the settings again, and reads every view again. */
  recheck: () => void;
  /** Bumped after every write, so every view reads again. */
  revision: number;
  changed: () => void;
  dialog: Dialog;
  setDialog: (dialog: Dialog) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  /** The clock, so "today" and "the last day" can be fixed in tests. */
  now: () => Date;
  /** What the server said the person should know after a write, kept across screens until dismissed. */
  notice: Notice | null;
  setNotice: (notice: Notice | null) => void;
}

/** A message from the server to keep in view, such as the warnings of a new session. */
export interface Notice {
  title: string;
  items: string[];
}

const AppContext = createContext<AppState | null>(null);

function initialTheme(): Theme {
  try {
    return window.localStorage.getItem("tab.theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

const systemClock = () => new Date();

export function AppProvider({ client, now = systemClock, children }: { client: TabClient; now?: () => Date; children: ReactNode }) {
  const [name, setName] = useState<NameState>({ state: "checking" });
  const [server, setServer] = useState<ServerState>({ state: "checking" });
  const [checks, setChecks] = useState(0);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    let live = true;
    client.settings().then(
      (s) => live && setName(s.name === null ? { state: "unset" } : { state: "set", name: s.name }),
      (error: unknown) => live && setName({ state: "error", error: errorMessage(error) }),
    );
    client.health().then(
      (health) => live && setServer({ state: "up", health }),
      (error: unknown) => live && setServer({ state: "down", reason: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
  }, [client, checks]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const changed = useCallback(() => setRevision((r) => r + 1), []);
  const recheck = useCallback(() => {
    setChecks((c) => c + 1);
    setRevision((r) => r + 1);
  }, []);
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    try {
      window.localStorage.setItem("tab.theme", t);
    } catch {
      // A browser without storage keeps the theme for this visit only.
    }
  }, []);

  const person = name.state === "set" ? name.name : null;
  const value = useMemo(
    () => ({ client, person, name, server, recheck, revision, changed, dialog, setDialog, theme, setTheme, now, notice, setNotice }),
    [client, person, name, server, recheck, revision, changed, dialog, theme, setTheme, now, notice],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const app = useContext(AppContext);
  if (app === null) throw new Error("useApp outside AppProvider");
  return app;
}

export type Async<T> =
  | { state: "loading" }
  | { state: "ok"; value: T }
  /** `status` is the HTTP status of an API error, 0 when nothing answered. */
  | { state: "error"; error: string; status: number | null };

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
      (error: unknown) =>
        live && setResult({ state: "error", error: errorMessage(error), status: error instanceof ApiError ? error.status : null }),
    );
    return () => {
      live = false;
    };
    // `load` is a fresh closure every render; `deps` says when it changes.
  }, [client, revision, ...deps]);

  return result;
}
