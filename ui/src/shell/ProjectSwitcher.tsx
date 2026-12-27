import { projectProblem } from "../api/derive";
import { useAsync } from "../lib/app";
import { hrefFor, projectHome, type Route } from "../lib/router";
import { usePopover } from "./usePopover";

/** The same section in another project, where that makes sense. */
function sameSectionIn(route: Route, project: string): Route {
  switch (route.screen) {
    case "sessions":
    case "session":
      return { screen: "sessions", project };
    case "knowledge":
      return { screen: "knowledge", project, path: null };
    case "code":
      return { screen: "code", project, path: null };
    case "status":
      return { ...route, project };
    case "genome":
      return { screen: "genome", project };
    case "hive":
      return { screen: "hive", project, tab: route.tab };
    case "inbox":
      return { screen: "inbox", project };
    case "later":
      return { ...route, project };
    default:
      return projectHome(project);
  }
}

/** Opens another project without going back to the hub view. */
export function ProjectSwitcher({ project, route }: { project: string; route: Route }) {
  const projects = useAsync((c) => c.projects(), []);
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const list = projects.state === "ok" ? projects.value : [];

  return (
    <div className="switcher" ref={ref}>
      <button type="button" className="switcher__button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="switcher__name">{project}</span>
        <span aria-hidden="true" className="switcher__caret">▾</span>
      </button>
      {open && (
        <div className="popover" role="menu" aria-label="Switch project">
          <div className="popover__section">
            {list.map((p) =>
              p.status === "ok" ? (
                <a
                  key={p.name}
                  role="menuitem"
                  className={`popover__item switcher__item${p.name === project ? " is-current" : ""}`}
                  href={hrefFor(sameSectionIn(route, p.name))}
                  onClick={() => setOpen(false)}
                >
                  <span>{p.name}</span>
                  {(p.waiting ?? 0) > 0 && <span className="count">{p.waiting}</span>}
                </a>
              ) : (
                <span key={p.name} className="popover__item is-disabled" title={projectProblem(p.status) ?? undefined}>
                  {p.name} <span className="muted">unavailable</span>
                </span>
              ),
            )}
          </div>
          <div className="popover__section">
            <a role="menuitem" className="popover__item" href={hrefFor({ screen: "hub" })} onClick={() => setOpen(false)}>
              All projects
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
