import type { TabClient } from "./api/client";
import { projectProblem } from "./api/derive";
import { AppProvider, useAsync } from "./lib/app";
import { HIVE_ENABLED } from "./lib/features";
import { hrefFor, useRoute, type Route } from "./lib/router";
import { Layouts } from "./guide/Layouts";
import { Boards } from "./screens/Boards";
import { Code } from "./screens/Code";
import { Genome } from "./screens/Genome";
import { Hive } from "./screens/Hive";
import { Hub } from "./screens/Hub";
import { Inbox } from "./screens/Inbox";
import { Knowledge } from "./screens/Knowledge";
import { Later } from "./screens/Later";
import { Session } from "./screens/Session";
import { Sessions } from "./screens/Sessions";
import { Status } from "./screens/Status";
import { Shell } from "./shell/Shell";
import { Workspace } from "./shell/ContextPanel";

function Screen({ route }: { route: Route }) {
  switch (route.screen) {
    case "hub":
      return <Hub />;
    case "inbox":
      return <Inbox project={route.project} />;
    case "sessions":
      return <Sessions project={route.project} />;
    case "session":
      return <Session key={`${route.project}/${route.id}`} project={route.project} id={route.id} entry={route.entry} tab={route.tab} />;
    case "knowledge":
      return <Knowledge key={route.project} project={route.project} path={route.path} at={route.at} />;
    case "code":
      return <Code key={route.project} project={route.project} path={route.path} />;
    case "status":
      return <Status key={route.project} project={route.project} view={route.view} show={route.show} />;
    case "genome":
      return <Genome key={route.project} project={route.project} />;
    case "hive":
      if (!HIVE_ENABLED) {
        return (
          <div className="screen">
            <h1>Hive is paused</h1>
            <p>
              Hive is switched off for now. <a href={hrefFor({ screen: "boards", project: route.project, board: null, issue: null })}>Go to Boards</a>
            </p>
          </div>
        );
      }
      return <Hive key={route.project} project={route.project} tab={route.tab} />;
    case "boards":
      return <Boards key={route.project} project={route.project} board={route.board} issue={route.issue} />;
    case "layouts":
      return <Layouts key={route.project} project={route.project} layout={route.layout} issue={route.issue} />;
    case "later":
      return <Later section={route.section} />;
    case "missing":
      return (
        <div className="screen">
          <h1>Nothing here</h1>
          <p>
            <a href={hrefFor({ screen: "hub" })}>Back to the hub view</a>
          </p>
        </div>
      );
  }
}

/** A project route for a project that is not registered, or cannot be opened. */
function ProjectGate({ route }: { route: Route }) {
  const projects = useAsync((c) => c.projects(), []);
  if ("project" in route && projects.state === "ok") {
    const p = projects.value.find((x) => x.name === route.project);
    const problem = p === undefined ? "This project is not registered with Tab." : projectProblem(p.status);
    if (problem !== null) {
      return (
        <Workspace title="">
          <div className="screen">
            <h1>{route.project}</h1>
            <p>{problem}</p>
            {p !== undefined && <p className="muted small">{p.path}</p>}
            <p>
              <a href={hrefFor({ screen: "hub" })}>Back to the hub view</a>
            </p>
          </div>
        </Workspace>
      );
    }
  }
  return <Screen route={route} />;
}

function Routed() {
  const route = useRoute();
  return (
    <Shell route={route}>
      <ProjectGate route={route} />
    </Shell>
  );
}

export function App({ client, now }: { client: TabClient; now?: () => Date }) {
  return (
    <AppProvider client={client} now={now}>
      <Routed />
    </AppProvider>
  );
}
