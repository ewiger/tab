import { useEffect, useRef, useState } from "react";
import { useAsync } from "../lib/app";
import { HIVE_ENABLED } from "../lib/features";
import { useLive } from "../lib/live";
import { useRoom } from "./Room";
import { hrefFor, type LaterSection, type Route, type Section } from "../lib/router";

const ALL_SECTIONS: { id: Section; label: string }[] = [
  { id: "boards", label: "Boards" },
  { id: "knowledge", label: "Knowledge" },
  { id: "code", label: "Code" },
  { id: "sessions", label: "Sessions" },
  { id: "inbox", label: "Inbox" },
  { id: "status", label: "Status" },
  { id: "genome", label: "Genome" },
  { id: "hive", label: "Hive" },
];

const SECTIONS = ALL_SECTIONS.filter((s) => HIVE_ENABLED || s.id !== "hive");

export const LATER: { id: LaterSection; label: string; phase: string; shows: string }[] = [
  { id: "discussions", label: "Discussions", phase: "the boards phase", shows: "Persistent forum-style threads, distinct from working sessions." },
  { id: "agents", label: "Agents", phase: "the Agent Relay phase", shows: "Every agent that has taken part in the project: its name, its roles, its sessions, its runtimes." },
  { id: "team", label: "Team", phase: "the members phase", shows: "The project's members and their roles." },
];

function currentSection(route: Route): Section | LaterSection | null {
  switch (route.screen) {
    case "inbox":
    case "sessions":
    case "knowledge":
    case "code":
    case "status":
    case "genome":
    case "hive":
    case "boards":
      return route.screen;
    case "session":
      return "sessions";
    case "later":
      return route.section;
    default:
      return null;
  }
}

function sectionRoute(section: Section, project: string): Route {
  switch (section) {
    case "knowledge":
      return { screen: "knowledge", project, path: null };
    case "code":
      return { screen: "code", project, path: null };
    case "status":
      return { screen: "status", project, view: "report", show: "all" };
    case "hive":
      return { screen: "hive", project, tab: null };
    case "boards":
      return { screen: "boards", project, board: null, issue: null };
    default:
      return { screen: section, project };
  }
}

/** Each section's mark, which stands for it while the menu is folded. */
const ICONS: Record<Section | LaterSection | "layouts", string> = {
  boards: "M3 3h4v14H3zM8.5 3h4v9h-4zM14 3h3v6h-3z",
  knowledge: "M4 3h9l3 3v11H4zM7 8h6M7 11h6M7 14h4",
  code: "M7 5l-5 5 5 5M13 5l5 5-5 5M11 4L9 16",
  sessions: "M3 4h14v9H9l-4 4v-4H3z",
  inbox: "M3 11l2-7h10l2 7v5H3zM3 11h4l1 2h4l1-2h4",
  status: "M3 16h14M5 16v-5M9 16V6M13 16V9M17 16V4",
  genome: "M6 3c0 7 8 7 8 14M14 3c0 7-8 7-8 14M7 5h6M7 15h6M9 9h2",
  hive: "M10 3l6 3.5v7L10 17l-6-3.5v-7z",
  discussions: "M3 4h10v7H8l-3 3v-3H3zM15 8h2v6h-1v3l-3-3h-3",
  agents: "M5 7h10v8H5zM10 7V4M8 10v2M12 10v2",
  team: "M7 9a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM2.5 16c0-3 2-5 4.500-5s4.500 2 4.500 5M13 9a2 2 0 100-4M14 11c2 0 3.500 2 3.500 5",
  layouts: "M3 4h14v12H3zM8 4v12M8 10h9",
};

function Icon({ section }: { section: keyof typeof ICONS }) {
  return (
    <svg className="project-menu__icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d={ICONS[section]} />
    </svg>
  );
}

/** A folded menu opens over the screen when the pointer rests on it, and closes with a choice. */
function usePeek(): { peeking: boolean; peek: (on: boolean) => void } {
  const [peeking, setPeeking] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const peek = (on: boolean) => {
    window.clearTimeout(timer.current);
    if (on) timer.current = window.setTimeout(() => setPeeking(true), 200);
    else setPeeking(false);
  };
  return { peeking, peek };
}

/** The one-level project menu down the left side. Only the Inbox carries a count. */
export function ProjectMenu({ project, route }: { project: string; route: Route }) {
  const live = useLive();
  const { menuFolded, toggleMenu } = useRoom();
  const { peeking, peek } = usePeek();
  const inbox = useAsync((c) => c.projectInbox(project), [project, live.revision]);
  const count = inbox.state === "ok" ? inbox.value.length : null;
  const current = currentSection(route);

  return (
    <nav
      className={`project-menu${menuFolded ? " project-menu--folded" : ""}${menuFolded && peeking ? " project-menu--peek" : ""}`}
      aria-label="Project menu"
      onPointerEnter={() => peek(true)}
      onPointerLeave={() => peek(false)}
      onClick={() => peek(false)}
    >
      <button type="button" className="project-menu__fold" aria-expanded={!menuFolded} onClick={toggleMenu} title="Cmd+B">
        <span aria-hidden="true">{menuFolded ? "»" : "«"}</span> <span className="project-menu__label">{menuFolded ? "Keep open" : "Fold"}</span>
      </button>
      <ul className="project-menu__list">
        {SECTIONS.map((s) => (
          <li key={s.id}>
            <a
              className={`project-menu__item${current === s.id ? " is-current" : ""}`}
              href={hrefFor(sectionRoute(s.id, project))}
              aria-current={current === s.id ? "page" : undefined}
            >
              <Icon section={s.id} />
              <span className="project-menu__label">{s.label}</span>
              {s.id === "inbox" && count !== null && count > 0 && (
                <span className="count" aria-label={`${count} waiting`} data-testid="menu-inbox-count">
                  {count}
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>
      <ul className="project-menu__list">
        <li>
          <a
            className={`project-menu__item${route.screen === "layouts" ? " is-current" : ""}`}
            href={hrefFor({ screen: "layouts", project, layout: "stage", issue: null })}
            aria-current={route.screen === "layouts" ? "page" : undefined}
          >
            <Icon section="layouts" />
            <span className="project-menu__label">Layouts</span>
            <span className="later-tag">trial</span>
          </a>
        </li>
      </ul>
      <hr className="project-menu__divider" />
      <ul className="project-menu__list project-menu__list--later">
        {LATER.map((s) => (
          <li key={s.id}>
            <a
              className={`project-menu__item project-menu__item--later${current === s.id ? " is-current" : ""}`}
              href={hrefFor({ screen: "later", project, section: s.id })}
              title={`Arrives in ${s.phase}`}
            >
              <Icon section={s.id} />
              <span className="project-menu__label">{s.label}</span>
              <span className="later-tag">later</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
