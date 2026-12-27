import { useAsync } from "../lib/app";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";
import { Genomes } from "./Hive";

/** What the project's products are made of: each genome of its vault, with its features and which are built. */
export function Genome({ project }: { project: string }) {
  const hive = useAsync((c) => c.hive(project), [project]);

  return (
    <Workspace title="Genome">
      <div className="screen hive">
        <header className="screen__head">
          <h1>Genome</h1>
          <p className="muted">What is built here, feature by feature. An active feature that is not expressed is open work.</p>
        </header>
        <div className="hive__body">
          {hive.state === "loading" && <Loading />}
          {hive.state === "error" && <Failed error={hive.error} />}
          {hive.state === "ok" && <Genomes hive={hive.value} project={project} />}
        </div>
      </div>
    </Workspace>
  );
}
