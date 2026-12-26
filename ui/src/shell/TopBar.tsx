import { LiveIndicator } from "../lib/live";
import { hrefFor, type Route } from "../lib/router";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { Search } from "./Search";
import { UserMenu } from "./UserMenu";

/** The top bar: the way back to the hub view, the switcher, search, the user menu. */
export function TopBar({ project, route }: { project: string | null; route: Route }) {
  return (
    <header className="topbar">
      <div className="topbar__left">
        <a className="brand" href={hrefFor({ screen: "hub" })} aria-label="Tab, the hub view">
          <img className="brand__mark" src="/logo.svg" alt="" />
          <span className="brand__name">Tab</span>
        </a>
        {project !== null && (
          <>
            <a className="topbar__back" href={hrefFor({ screen: "hub" })}>
              ‹ Hub
            </a>
            <ProjectSwitcher project={project} route={route} />
          </>
        )}
      </div>
      <div className="topbar__center">
        <Search key={project ?? ""} project={project} />
      </div>
      <div className="topbar__right">
        <LiveIndicator />
        <UserMenu />
      </div>
    </header>
  );
}
