import { useEffect, useMemo, useState, type ReactNode } from "react";
import { mergeEvents, splitFrontmatter, streamOrder } from "../api/derive";
import { statusFolder } from "../api/status";
import type { Event } from "../api/types";
import { Markdown } from "../components/Markdown";
import { SessionsStatus } from "../components/SessionsStatus";
import { useApp, useAsync } from "../lib/app";
import { useLive } from "../lib/live";
import { hrefFor, type LogShow, type StatusView } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Activity } from "./Activity";
import { Failed, Loading } from "./common";

function Head({ project, view }: { project: string; view: StatusView }) {
  const tab = (v: StatusView, label: string) => (
    <a
      className={`tabs__tab${view === v ? " is-current" : ""}`}
      href={hrefFor({ screen: "status", project, view: v, show: "all" })}
      aria-current={view === v ? "page" : undefined}
    >
      {label}
    </a>
  );
  return (
    <header className="status-head">
      <h1>Status</h1>
      <nav className="tabs" aria-label="Status views">
        {tab("report", "Report")}
        {tab("log", "Log")}
      </nav>
    </header>
  );
}

/** The report over every session of the project. */
function ProjectReport({ project, events, onWritten }: { project: string; events: Event[]; onWritten: (events: Event[]) => void }) {
  const live = useLive();
  const read = useAsync(async (c) => {
    const [sessions, waiting] = await Promise.all([c.discussions(project), c.projectWaiting(project)]);
    return sessions.map((s) => ({ ...s, waiting_on: waiting.find((w) => w.discussion === s.id)?.items ?? [] }));
  }, [project, live.revision]);
  if (read.state === "loading") return <Loading />;
  if (read.state === "error") return <Failed error={read.error} />;
  return <SessionsStatus project={project} scope="project" sessions={read.value} events={events} onWritten={onWritten} />;
}

/** The project's status folder, as it is on disk. Reading it asks nobody. */
function WhereWeStand({ project }: { project: string }) {
  const { now } = useApp();
  const [reads, setReads] = useState(0);
  const folder = useAsync(async (c) => {
    const found = statusFolder(await c.cards(project));
    const note = found === null || found.note === null ? null : await c.card(project, found.note.path);
    return { found, note, at: now().toTimeString().slice(0, 8) };
  }, [project, reads]);

  let content: ReactNode;
  if (folder.state === "loading") content = <Loading />;
  else if (folder.state === "error") content = <Failed error={folder.error} />;
  else if (folder.value.found === null) {
    content = <p className="muted">This project has no status folder: no folder named status with a card in it.</p>;
  } else {
    const { found, note } = folder.value;
    content = (
      <>
        {found.cards.length > 0 && (
          <nav className="status-cards" aria-label="Status cards">
            {found.cards.map((c) => (
              <a key={c.path} href={hrefFor({ screen: "knowledge", project, path: c.path })} title={c.path}>
                {c.title}
              </a>
            ))}
          </nav>
        )}
        {note === null ? (
          <p className="muted">
            <code>{found.path}/</code> has no folder note, <code>index.hmd</code>, to show here.
          </p>
        ) : (
          <article className="status-note">
            <p className="document__path muted">
              <a href={hrefFor({ screen: "knowledge", project, path: note.path })}>{note.path}</a>
            </p>
            <Markdown
              source={splitFrontmatter(note.source).body}
              cardPath={note.path}
              references={note.references}
              cardHref={(p) => hrefFor({ screen: "knowledge", project, path: p })}
            />
          </article>
        )}
      </>
    );
  }

  return (
    <section className="status-section" aria-labelledby="status-folder">
      <div className="status-section__head">
        <h2 id="status-folder">Where we stand</h2>
        {folder.state === "ok" && <span className="muted small">files read at {folder.value.at}</span>}
        <button type="button" className="button button--small" onClick={() => setReads((n) => n + 1)} title="Reads the status folder again. Asks nobody.">
          Read the files again
        </button>
      </div>
      {content}
    </section>
  );
}

/**
 * How the project stands: the report, with the latest status question and its
 * answer, the agents and the status folder, and behind it the log of every
 * event. Opening either writes nothing.
 */
export function Status({ project, view, show }: { project: string; view: StatusView; show: LogShow }) {
  const live = useLive();
  // There is no project-wide events route, so the first read takes every
  // session's events; after it, new entries come from the project's stream,
  // and everything is read again only when a session appears or the stream
  // was down.
  const data = useAsync(async (c) => {
    const sessions = await c.discussions(project);
    const events = (await Promise.all(sessions.map((s) => c.events(project, s.id)))).flat();
    return { sessions, events: streamOrder(events) };
  }, [project, live.resync]);
  const [arrived, setArrived] = useState<Event[]>([]);
  useEffect(() => live.listen((m) => m.type === "entry" && setArrived((a) => [...a, m.event])), [live.listen]);
  const events = useMemo(() => mergeEvents(data.state === "ok" ? data.value.events : [], arrived), [data, arrived]);

  const head = <Head project={project} view={view} />;
  if (view === "log" && data.state === "ok") {
    return <Activity key={show} project={project} sessions={data.value.sessions} events={events} show={show} head={head} />;
  }
  return (
    <Workspace title="Event">
      <div className="screen status">
        {head}
        {data.state === "loading" && <Loading />}
        {data.state === "error" && <Failed error={data.error} />}
        {view === "report" && (
          <>
            {data.state === "ok" && <ProjectReport project={project} events={events} onWritten={(more) => setArrived((a) => [...a, ...more])} />}
            <WhereWeStand project={project} />
          </>
        )}
      </div>
    </Workspace>
  );
}
