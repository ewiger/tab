import { useEffect, useMemo, useState, type ReactNode } from "react";
import { localMinute } from "../api/derive";
import { errorMessage } from "../api/errors";
import {
  ACTIVE_DAYS,
  activeSessions,
  agentRows,
  askable,
  openQuestion,
  statusRequest,
  statusThreads,
  type AgentRow,
  type Askable,
  type SessionState,
  type StatusThread,
} from "../api/status";
import type { Event } from "../api/types";
import { useApp } from "../lib/app";
import { day, displayName, shortSession, when } from "../lib/format";
import { useLive } from "../lib/live";
import { hrefFor } from "../lib/router";
import { SetNamePrompt } from "../screens/common";
import { EntryCard, whoClass } from "./EntryCard";
import { Markdown } from "./Markdown";

type Scope = "project" | "session";

interface Props {
  project: string;
  /** Every session of the project, or the one a session's Status tab is about. */
  scope: Scope;
  sessions: SessionState[];
  /** The sessions' events, in stream order. */
  events: Event[];
  /** Hands over what was written or read again, before the stream reports it. */
  onWritten: (events: Event[]) => void;
}

function entryHref(project: string, event: Event): string {
  return hrefFor({ screen: "session", project, id: event.discussion, entry: event.id, tab: "conversation" });
}

/** An unanswered question, and why nothing may be happening: Tab does not run the agent. */
function Waiting({ question, today }: { question: Event; today: string }) {
  const agent = question.to.join(", ");
  return (
    <div className="status-waiting" role="status" aria-label="Unanswered question">
      <p>
        <strong>Not answered yet.</strong> {displayName(question.author)} asked {agent} at {when(question.at, today)}.
      </p>
      <p className="muted small">
        Tab does not run agents, so {agent} may not have read this. It gets the question if it is waiting on Tab with <code>tab wait</code>, or
        else when it is next started and reads what waits on it.
      </p>
    </div>
  );
}

function Answered({ project, scope, thread, today }: { project: string; scope: Scope; thread: StatusThread; today: string }) {
  return (
    <>
      <div className="status-answers">
        {[...thread.answers].reverse().map((a) => (
          <EntryCard key={a.id} event={a} answers={thread.question} today={today} />
        ))}
      </div>
      <p className="muted small">
        {displayName(thread.question.author)} asked at {when(thread.question.at, today)}.{" "}
        <a href={entryHref(project, thread.question)}>Open in the conversation</a>
        {scope === "project" && <> of {shortSession(thread.question.discussion)}</>}
      </p>
    </>
  );
}

/** Whom to ask, and the one button here that writes something. */
function Ask({ project, scope, sessions, threads, onWritten }: Omit<Props, "events"> & { threads: StatusThread[] }) {
  const { client, person } = useApp();
  const live = useLive();
  const [picked, setPicked] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targets = useMemo(() => askable(sessions), [sessions]);
  const target = targets.find((t) => t.session.id === picked) ?? targets[0];

  // The first choice stays: a session that becomes active while the person
  // reads must not change whom the button writes to.
  const first = target?.session.id ?? null;
  useEffect(() => setPicked(first), [first]);

  if (target === undefined) {
    return (
      <div className="status-ask">
        <button type="button" className="button button--primary" disabled>
          Ask for a status
        </button>
        <p className="muted small">
          {scope === "session" ? (
            sessions.some((s) => s.layout === "legacy") ? (
              "This session is in the older layout, without feedback/, so no question can be written to it."
            ) : (
              "There is nobody to ask: no agent in this session has the role of orchestrator."
            )
          ) : (
            <>
              There is nobody to ask: no session of this project has an agent whose role is orchestrator.{" "}
              <a href={hrefFor({ screen: "sessions", project })}>Go to Sessions</a>
            </>
          )}
        </p>
      </div>
    );
  }
  if (person === null) return <SetNamePrompt />;

  const name = target.orchestrator.name;
  const id = target.session.id;
  const open = openQuestion(threads, target);

  async function ask(who: string, to: Askable) {
    setAsking(true);
    setError(null);
    try {
      // Read again first: a question written in another window, or while the
      // stream was down, must not be asked twice.
      const now = await client.events(project, id);
      onWritten(openQuestion(statusThreads(now), to) !== null ? now : [await client.postFeedback(project, id, statusRequest(who, name))]);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="status-ask">
      <div className="status-ask__row">
        <button type="button" className="button button--primary" disabled={asking || open !== null} onClick={() => void ask(person, target)}>
          {asking ? "Writing the question…" : `Ask ${name} for a status`}
        </button>
        {scope === "project" && (
          <label className="filter">
            <span className="muted">in</span>
            <select aria-label="Session to ask in" value={id} disabled={asking} onChange={(e) => setPicked(e.target.value)}>
              {targets.map((t) => (
                <option key={t.session.id} value={t.session.id}>
                  {shortSession(t.session.id)} · {t.orchestrator.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="muted small">
        {open !== null
          ? `${name} has not answered the last question in this session, so it is not asked again.`
          : `Writes a question in ${scope === "session" ? "this" : "the"} session, as you. It stays there.`}
        {live.status === "reconnecting" && " The stream of new entries dropped; an answer shows once it is back."}
      </p>
      {error !== null && (
        <p className="form-error" role="alert">
          The question was not written: {error}
        </p>
      )}
    </div>
  );
}

/** The latest status question and its answer, and the button that asks. */
function FromTheOrchestrator({ project, scope, sessions, events, onWritten }: Props) {
  const today = useToday();
  const threads = useMemo(() => statusThreads(events), [events]);
  const latest = threads[0];
  const answered = threads.find((t) => t.answers.length > 0);

  return (
    <section className="status-section" aria-labelledby="status-orchestrator">
      <h2 id="status-orchestrator">From the orchestrator</h2>
      <Ask project={project} scope={scope} sessions={sessions} threads={threads} onWritten={onWritten} />
      {latest === undefined && <p className="muted">Nobody has asked for a status yet.</p>}
      {latest !== undefined && latest.answers.length === 0 && (
        <>
          <Waiting question={latest.question} today={today} />
          <p className="muted small">
            <a href={entryHref(project, latest.question)}>Open in the conversation</a>
            {scope === "project" && <> of {shortSession(latest.question.discussion)}</>}
          </p>
        </>
      )}
      {answered !== undefined && (
        <>
          {answered !== latest && <h3 className="panel-heading">The last answer, to an earlier question</h3>}
          <Answered project={project} scope={scope} thread={answered} today={today} />
        </>
      )}
      {scope === "project" && threads.length > 1 && (
        <p className="small">
          <a href={hrefFor({ screen: "status", project, view: "log", show: "status" })}>All {threads.length} status questions, in the log</a>
        </p>
      )}
    </section>
  );
}

/** Entries as links into the conversation, each with who it is from or to. */
function EntryLinks({ project, items, today }: { project: string; items: { entry: Event; who: string }[]; today: string }) {
  return (
    <ul>
      {items.map(({ entry, who }) => (
        <li key={`${entry.id} ${who}`}>
          <a href={entryHref(project, entry)}>{entry.subject}</a>{" "}
          <span className="muted small">
            {who} {when(entry.at, today)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What waits between agents, folded to its count: agents rarely answer every entry, so most of it needs nobody. */
function Folded({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="agent-row__entries">
      <summary>{label}</summary>
      {children}
    </details>
  );
}

function AgentItem({ project, scope, row, today }: { project: string; scope: Scope; row: AgentRow; today: string }) {
  const { agent, session, last } = row;
  return (
    <li className={`agent-row ${whoClass(agent.name.toLowerCase())}`} aria-label={scope === "project" ? `${agent.name} in ${shortSession(session.id)}` : agent.name}>
      <div className="agent-row__who">
        <strong className="agent-row__name">{agent.name}</strong> <span className="muted">{agent.role}</span>
        {scope === "project" && (
          <a className="agent-row__session small" href={hrefFor({ screen: "session", project, id: session.id, entry: null, tab: "status" })}>
            {shortSession(session.id)}
          </a>
        )}
      </div>
      <div className="agent-row__what">
        {last === null ? (
          <p className="muted">Has written nothing in this session yet.</p>
        ) : (
          <p>
            <a href={entryHref(project, last)}>{last.subject}</a> <span className="muted small">last heard from {when(last.at, today)}</span>
          </p>
        )}
        {row.onPerson.length > 0 && (
          <div className="agent-row__entries agent-row__entries--you">
            <span className="agent-row__label">Waiting on you ({row.onPerson.length})</span>
            <EntryLinks project={project} items={row.onPerson.map((entry) => ({ entry, who: "" }))} today={today} />
          </div>
        )}
        {row.waitsOn.length > 0 && (
          <Folded label={`No answer yet from ${row.waitsOn.map((w) => `${w.name} (${w.entries.length})`).join(", ")}`}>
            <EntryLinks project={project} items={row.waitsOn.flatMap((w) => w.entries.map((entry) => ({ entry, who: `to ${w.name}` })))} today={today} />
          </Folded>
        )}
        {row.onAgent.length > 0 && (
          <Folded label={`Not answered by ${agent.name} (${row.onAgent.length})`}>
            <EntryLinks project={project} items={row.onAgent.map((entry) => ({ entry, who: `from ${displayName(entry.author)}` }))} today={today} />
          </Folded>
        )}
      </div>
    </li>
  );
}

/** Who is in the sessions, what each last wrote, and what waits on whom. */
function Agents({ project, scope, sessions, events }: Omit<Props, "onWritten">) {
  const { person, now } = useApp();
  const today = useToday();
  const shown = scope === "session" ? sessions : activeSessions(sessions, localMinute(now()));
  const rows = agentRows(shown, events, person);
  const lists = shown.filter((s) => s.waiting_on.length > 0);
  const older = sessions.length - shown.length;

  return (
    <section className="status-section" aria-labelledby="status-agents">
      <h2 id="status-agents">Agents</h2>
      {lists.map((s) => (
        <div key={s.id} className="status-summary">
          <h3 className="panel-heading">
            Waiting on, as the summary{scope === "project" && ` of ${shortSession(s.id)}`} says
          </h3>
          <ul>
            {s.waiting_on.map((item, i) => (
              <li key={i}>
                <Markdown source={item} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="muted small">
        Read from what the agents wrote. Tab cannot tell whether an agent is running, and an entry without an answer may not need one.
      </p>
      {rows.length === 0 ? (
        <p className="muted">No agent is in the roster yet.</p>
      ) : (
        <ul className="agent-rows" aria-label="Agents">
          {rows.map((r) => (
            <AgentItem key={`${r.session.id}/${r.agent.name}`} project={project} scope={scope} row={r} today={today} />
          ))}
        </ul>
      )}
      {older > 0 && (
        <p className="muted small">
          {older === 1 ? "1 session" : `${older} sessions`} with no entry in the last {ACTIVE_DAYS} days {older === 1 ? "is" : "are"} left out.{" "}
          <a href={hrefFor({ screen: "sessions", project })}>All sessions</a>
        </p>
      )}
    </section>
  );
}

function useToday(): string {
  const { now } = useApp();
  return day(localMinute(now()));
}

/**
 * Where the sessions stand: the orchestrator's report, then the agents. The
 * project's Status page shows it for every session, and a session's Status
 * tab for that one.
 */
export function SessionsStatus(props: Props) {
  return (
    <>
      <FromTheOrchestrator {...props} />
      <Agents {...props} />
    </>
  );
}
