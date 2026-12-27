import { useAsync } from "../lib/app";
import { HIVE_ENABLED } from "../lib/features";
import { useLive } from "../lib/live";
import { hrefFor, type LaterSection, type Route, type Section } from "../lib/router";

const ALL_SECTIONS: { id: Section; label: string }[] = [
  { id: "boards", label: "Boards" },
  { id: "knowledge", label: "Knowledge" },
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

/** The one-level project menu down the left side. Only the Inbox carries a count. */
export function ProjectMenu({ project, route }: { project: string; route: Route }) {
  const live = useLive();
  const inbox = useAsync((c) => c.projectInbox(project), [project, live.revision]);
  const count = inbox.state === "ok" ? inbox.value.length : null;
  const current = currentSection(route);

  return (
    <nav className="project-menu" aria-label="Project menu">
      <ul className="project-menu__list">
        {SECTIONS.map((s) => (
          <li key={s.id}>
            <a
              className={`project-menu__item${current === s.id ? " is-current" : ""}`}
              href={hrefFor(sectionRoute(s.id, project))}
              aria-current={current === s.id ? "page" : undefined}
            >
              <span>{s.label}</span>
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
            <span>Layouts</span>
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
              <span>{s.label}</span>
              <span className="later-tag">later</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
