import { useEffect, useState } from "react";
import type { Event } from "../api/types";
import { mergeEvents, streamOrder } from "../api/derive";
import { whoClass } from "../components/EntryCard";
import { Markdown } from "../components/Markdown";
import { useAsync } from "../lib/app";
import { useLive } from "../lib/live";
import { day, displayName, entryName, shortSession, when } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

type Period = "today" | "all";

function EventPanel({ project, event, byId }: { project: string; event: Event | null; byId: Map<string, Event> }) {
  if (event === null) return <p className="muted small">Select an event to see it here.</p>;
  const answers = event.re === null ? null : (byId.get(event.re) ?? null);
  return (
    <div className="event-panel">
      <p className="event-panel__who">
        <strong>{displayName(event.author)}</strong> · {when(event.at, null)}
      </p>
      <p className="event-panel__meta">
        {event.kind !== null && <span className={`kind kind--${event.kind}`}>{event.kind}</span>}
        <span className="tag">{event.line} line</span>
      </p>
      <p className="muted small">to {event.to.join(", ")}</p>
      {(answers !== null || event.re_text !== null) && <p className="muted small">re {answers !== null ? entryName(answers) : event.re_text}</p>}
      <h4 className="event-panel__subject">{event.subject}</h4>
      <Markdown source={event.body} />
      <p className="small">
        <a href={hrefFor({ screen: "session", project, id: event.discussion, entry: event.id, tab: "conversation" })}>Open in {shortSession(event.discussion)}</a>
      </p>
      <p className="muted small">
        <code>{event.source.path}</code>
      </p>
    </div>
  );
}

/** Every event of the project's sessions, the agent line and the human line side by side. */
export function Activity({ project }: { project: string }) {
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
  const [session, setSession] = useState("all");
  const [who, setWho] = useState("all");
  const [period, setPeriod] = useState<Period>("today");
  const [selected, setSelected] = useState<string | null>(null);

  if (data.state === "loading") return <Workspace title="Event"><Loading /></Workspace>;
  if (data.state === "error") return <Workspace title="Event"><Failed error={data.error} /></Workspace>;

  const { sessions } = data.value;
  const events = mergeEvents(data.value.events, arrived);
  const last = events[events.length - 1];
  const today = last === undefined ? null : day(last.at);
  const authors = [...new Set(events.map((e) => e.author))].sort();
  const shown = events.filter(
    (e) =>
      (session === "all" || e.discussion === session) &&
      (who === "all" || e.author === who) &&
      (period === "all" || today === null || day(e.at) === today),
  );
  const byId = new Map(events.map((e) => [e.id, e]));
  const current = selected === null ? null : (byId.get(selected) ?? null);

  return (
    <Workspace title="Event" panel={<EventPanel project={project} event={current} byId={byId} />}>
      <div className="screen activity">
        <div className="activity__filters">
          <label className="filter">
            <span className="muted">session</span>
            <select aria-label="Session" value={session} onChange={(e) => setSession(e.target.value)}>
              <option value="all">all</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {shortSession(s.id)}
                </option>
              ))}
            </select>
          </label>
          <label className="filter">
            <span className="muted">who</span>
            <select aria-label="Participant" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="all">all</option>
              {authors.map((a) => (
                <option key={a} value={a}>
                  {displayName(a)}
                </option>
              ))}
            </select>
          </label>
          <label className="filter">
            <span className="muted">when</span>
            <select aria-label="Time" value={period} onChange={(e) => setPeriod(e.target.value === "all" ? "all" : "today")}>
              <option value="today">today</option>
              <option value="all">all time</option>
            </select>
          </label>
        </div>
        <div className="timeline" role="table" aria-label="Timeline">
          <div className="timeline__head" role="row">
            <span role="columnheader" className="timeline__time-col" />
            <span role="columnheader">agents</span>
            <span role="columnheader">people</span>
          </div>
          {shown.length === 0 && <p className="muted">No events match.</p>}
          {shown.map((e) => {
            const cell = (
              <button
                type="button"
                className={`timeline__event timeline__event--${e.line}${selected === e.id ? " is-current" : ""}`}
                onClick={() => setSelected(e.id)}
              >
                <span className={`timeline__author ${e.line === "agent" ? whoClass(e.author) : ""}`}>{displayName(e.author)}</span>
                <span className="timeline__subject">{e.subject}</span>
                {e.kind !== null && <span className={`kind kind--${e.kind}`}>{e.kind}</span>}
                {session === "all" && <span className="timeline__session muted">{shortSession(e.discussion)}</span>}
              </button>
            );
            return (
              <div key={e.id} className="timeline__row" role="row" data-line={e.line}>
                <span className="timeline__time" role="cell">
                  {when(e.at, today)}
                </span>
                <span role="cell" className="timeline__cell">
                  {e.line === "agent" && cell}
                </span>
                <span role="cell" className="timeline__cell timeline__cell--human">
                  {e.line === "human" && cell}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </Workspace>
  );
}
