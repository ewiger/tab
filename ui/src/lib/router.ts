import { useSyncExternalStore } from "react";

/** The sections of the project menu, in its order. */
export type Section = "boards" | "knowledge" | "code" | "sessions" | "inbox" | "status" | "genome" | "hive";
/** The sections that arrive in later phases. */
export type LaterSection = "discussions" | "agents" | "team";

export const LATER_SECTIONS: readonly LaterSection[] = ["discussions", "agents", "team"];

export type Route =
  | { screen: "hub" }
  | { screen: "inbox"; project: string }
  | { screen: "sessions"; project: string }
  | { screen: "session"; project: string; id: string; entry: string | null; tab: SessionTab }
  /** `at` is a place in the card: a heading, or `^id` for a block. */
  | { screen: "knowledge"; project: string; path: string | null; at?: string }
  | { screen: "code"; project: string; path: string | null }
  | { screen: "status"; project: string; view: StatusView; show: LogShow }
  | { screen: "genome"; project: string }
  | { screen: "hive"; project: string; tab: HiveTab | null }
  | { screen: "boards"; project: string; board: string | null; issue: string | null }
  | { screen: "later"; project: string; section: LaterSection }
  | { screen: "layouts"; project: string; layout: LayoutId; issue: string | null }
  | { screen: "missing"; hash: string };

/** The tabs of a session. A link that names none opens the conversation when it names an entry, and Status otherwise. */
export type SessionTab = "status" | "conversation" | "summary" | "plan";

/** The two views of the Status section: the report, and the log of every event. */
export type StatusView = "report" | "log";

/** What the log starts with: every event, or the status questions and their answers. */
export type LogShow = "all" | "status";

/** The arrangements of the editor, the chat and the board that the prototype offers. */
export type LayoutId = "stage" | "columns" | "chat";

export const LAYOUT_IDS: readonly LayoutId[] = ["stage", "columns", "chat"];

function isLayout(s: string | null): s is LayoutId {
  return (LAYOUT_IDS as readonly (string | null)[]).includes(s);
}

/** The tabs of the Hive section; null opens the first the project has. */
export type HiveTab = "population" | "genomes" | "interactions" | "leaps" | "seeds";

export const HIVE_TABS: readonly HiveTab[] = ["population", "genomes", "interactions", "leaps", "seeds"];

function isHiveTab(s: string): s is HiveTab {
  return (HIVE_TABS as readonly string[]).includes(s);
}

function isLater(s: string): s is LaterSection {
  return (LATER_SECTIONS as readonly string[]).includes(s);
}

function isTab(s: string | null): s is SessionTab {
  return s === "status" || s === "conversation" || s === "summary" || s === "plan";
}

function defaultTab(entry: string | null): SessionTab {
  return entry === null ? "status" : "conversation";
}

/** Where a project opens: its boards. */
export function projectHome(project: string): Route {
  return { screen: "boards", project, board: null, issue: null };
}

/** Reads a route from a location hash such as `#/p/tab/inbox`. */
export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  const [pathPart = "", queryPart = ""] = raw.split("?", 2);
  const query = new URLSearchParams(queryPart);
  const segments = pathPart.split("/").filter((s) => s !== "").map(decodeURIComponent);
  const [first, project, section, ...rest] = segments;

  if (first === undefined) return { screen: "hub" };
  if (first !== "p" || project === undefined) return { screen: "missing", hash };

  switch (section) {
    case undefined:
      return projectHome(project);
    case "inbox":
      return { screen: "inbox", project };
    case "sessions": {
      const id = rest[0];
      if (id === undefined) return { screen: "sessions", project };
      const tab = query.get("tab");
      const entry = query.get("entry");
      return { screen: "session", project, id, entry, tab: isTab(tab) ? tab : defaultTab(entry) };
    }
    case "knowledge":
      return { screen: "knowledge", project, path: rest.length === 0 ? null : rest.join("/"), ...(query.get("at") === null ? {} : { at: query.get("at") ?? "" }) };
    case "code":
      return { screen: "code", project, path: rest.length === 0 ? null : rest.join("/") };
    case "status": {
      const view = rest[0];
      if (view === undefined) return { screen: "status", project, view: "report", show: "all" };
      return view === "log" ? { screen: "status", project, view, show: query.get("show") === "status" ? "status" : "all" } : { screen: "missing", hash };
    }
    // The log was a section of its own, Activity, and its links still open it.
    case "activity":
      return { screen: "status", project, view: "log", show: "all" };
    case "genome":
      return rest.length === 0 ? { screen: "genome", project } : { screen: "missing", hash };
    case "hive": {
      const which = rest[0];
      if (which === undefined) return { screen: "hive", project, tab: null };
      return isHiveTab(which) ? { screen: "hive", project, tab: which } : { screen: "missing", hash };
    }
    case "boards":
      return rest.length === 0 ? { screen: "boards", project, board: query.get("board"), issue: query.get("issue") } : { screen: "missing", hash };
    case "layouts": {
      const layout = query.get("layout");
      return { screen: "layouts", project, layout: isLayout(layout) ? layout : "stage", issue: query.get("issue") };
    }
    case "later": {
      const which = rest[0];
      return which !== undefined && isLater(which) ? { screen: "later", project, section: which } : { screen: "missing", hash };
    }
    default:
      return { screen: "missing", hash };
  }
}

const enc = encodeURIComponent;

/** The hash for a route, the inverse of `parseRoute`. */
export function hrefFor(route: Route): string {
  switch (route.screen) {
    case "hub":
      return "#/";
    case "inbox":
      return `#/p/${enc(route.project)}/inbox`;
    case "sessions":
      return `#/p/${enc(route.project)}/sessions`;
    case "session": {
      const query = new URLSearchParams();
      if (route.tab !== defaultTab(route.entry)) query.set("tab", route.tab);
      if (route.entry !== null) query.set("entry", route.entry);
      const q = query.toString();
      return `#/p/${enc(route.project)}/sessions/${enc(route.id)}${q === "" ? "" : `?${q}`}`;
    }
    case "knowledge":
    case "code": {
      const at = route.screen === "knowledge" && route.at !== undefined ? `?at=${enc(route.at)}` : "";
      return `#/p/${enc(route.project)}/${route.screen}${route.path === null ? "" : `/${route.path.split("/").map(enc).join("/")}`}${at}`;
    }
    case "status":
      return `#/p/${enc(route.project)}/status${route.view === "report" ? "" : `/log${route.show === "all" ? "" : `?show=${route.show}`}`}`;
    case "genome":
      return `#/p/${enc(route.project)}/genome`;
    case "hive":
      return `#/p/${enc(route.project)}/hive${route.tab === null ? "" : `/${route.tab}`}`;
    case "boards": {
      const query = new URLSearchParams();
      if (route.board !== null) query.set("board", route.board);
      if (route.issue !== null) query.set("issue", route.issue);
      const q = query.toString();
      return `#/p/${enc(route.project)}/boards${q === "" ? "" : `?${q}`}`;
    }
    case "layouts":
      return `#/p/${enc(route.project)}/layouts?layout=${route.layout}${route.issue === null ? "" : `&issue=${enc(route.issue)}`}`;
    case "later":
      return `#/p/${enc(route.project)}/later/${route.section}`;
    case "missing":
      return route.hash;
  }
}

export function navigate(route: Route): void {
  window.location.hash = hrefFor(route);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return parseRoute(hash);
}

/** The project a route belongs to, or null on the hub view. */
export function projectOf(route: Route): string | null {
  return "project" in route ? route.project : null;
}
