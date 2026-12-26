import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Diagnostic, DiscussionDetail, Event, Participant } from "../api/types";
import { addressedTo, mergeEvents, orchestratorOf, waitingOn, waitingOnAgent } from "../api/derive";
import { Composer, emptyDraft, type Draft } from "../components/Composer";
import { EntryCard, whoClass } from "../components/EntryCard";
import { InviteAgent } from "../components/InviteAgent";
import { Markdown } from "../components/Markdown";
import { SessionsStatus } from "../components/SessionsStatus";
import { useApp, useAsync } from "../lib/app";
import { useLive } from "../lib/live";
import { day, displayName, hhmm } from "../lib/format";
import { hrefFor, type SessionTab } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading, SetNamePrompt } from "./common";

type Filter = "all" | "line:agent" | "line:human" | "me" | `who:${string}`;

function parseFilter(value: string): Filter {
  if (value === "line:agent" || value === "line:human" || value === "me") return value;
  if (value.startsWith("who:")) return `who:${value.slice(4)}`;
  return "all";
}

function applyFilter(events: Event[], filter: Filter, person: string | null): Event[] {
  if (filter === "all") return events;
  if (filter === "line:agent") return events.filter((e) => e.line === "agent");
  if (filter === "line:human") return events.filter((e) => e.line === "human");
  if (filter === "me") return person === null ? [] : events.filter((e) => e.line === "agent" && addressedTo(e, person));
  const who = filter.slice(4);
  return events.filter((e) => e.author === who);
}

/** Within a few lines of the end of the scrolled area. */
function nearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
}

/** The detail's diagnostics, then those the stream reported that the detail does not carry yet. */
function mergeDiagnostics(read: readonly Diagnostic[], streamed: readonly Diagnostic[]): Diagnostic[] {
  const key = (x: Diagnostic) => `${x.kind}|${x.path ?? ""}|${x.line ?? ""}|${x.event ?? ""}|${x.message}`;
  const seen = new Set(read.map(key));
  const out = [...read];
  for (const x of streamed) {
    if (!seen.has(key(x))) {
      seen.add(key(x));
      out.push(x);
    }
  }
  return out;
}

/** The roster member an author is, matching the file name to the name. */
function memberName(roster: Participant[], author: string): string {
  return roster.find((m) => m.name.toLowerCase() === author.toLowerCase())?.name ?? displayName(author);
}

/** What waits on an agent, as the person's inbox shows what waits on them: a count, opening the entries. */
function AgentWaiting({ project, discussion, name, events }: { project: string; discussion: DiscussionDetail; name: string; events: Event[] }) {
  const [open, setOpen] = useState(false);
  const waiting = waitingOnAgent(events, name);
  if (waiting.length === 0) return null;
  return (
    <div className="roster__waiting">
      <button
        type="button"
        className="roster__waiting-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {waiting.length} waiting on {name}
      </button>
      {open && (
        <ul className="roster__waiting-list">
          {[...waiting].reverse().map((e) => (
            <li key={e.id}>
              <a href={hrefFor({ screen: "session", project, id: discussion.id, entry: e.id, tab: "conversation" })}>
                <span className="muted small">
                  {memberName(discussion.roster, e.author)} · {hhmm(e.at)}
                  {e.line === "human" && e.kind !== null && <> · {e.kind}</>}
                </span>{" "}
                {e.subject}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Roster({ project, discussion, events, person }: { project: string; discussion: DiscussionDetail; events: Event[]; person: string | null }) {
  const waitingList = discussion.waiting_on;
  const lastOf = (name: string) => {
    const mine = events.filter((e) => e.author.toLowerCase() === name.toLowerCase());
    const last = mine[mine.length - 1];
    return last === undefined ? null : hhmm(last.at);
  };
  return (
    <div className="roster">
      <ul className="roster__list">
        {discussion.roster.map((m) => {
          const last = lastOf(m.name);
          return (
            <li key={m.name} className={`roster__member roster__member--${m.kind}`}>
              <span className={`roster__dot ${m.kind === "agent" ? whoClass(m.name.toLowerCase()) : "roster__dot--human"}`} aria-hidden="true" />
              <div className="roster__text">
                <div className="roster__line">
                  <strong>{m.name}</strong>
                  <span className="tag">{m.kind}</span>
                </div>
                <div className="roster__role muted">{m.role}</div>
                <div className="roster__meta muted small">
                  {m.session !== null && <code>{m.session}</code>}
                  {last !== null && <span>last {last}</span>}
                </div>
                {m.kind === "agent" && <AgentWaiting project={project} discussion={discussion} name={m.name} events={events} />}
              </div>
            </li>
          );
        })}
      </ul>
      {discussion.layout === "current" && <InviteAgent key={discussion.id} project={project} id={discussion.id} />}
      {waitingList.length > 0 && (
        <>
          <h3 className="panel-heading">Waiting on {person === null ? "you" : displayName(person)}</h3>
          <ol className="waiting-on">
            {waitingList.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

interface Props {
  project: string;
  id: string;
  entry: string | null;
  tab: SessionTab;
}

/** A session: its status, conversation, summary and plan, the roster beside them. */
export function Session({ project, id, entry, tab }: Props) {
  const { client, person, changed } = useApp();
  const live = useLive();
  // The detail (roster, summary, diagnostics with the rewrites seen) is one
  // read, taken again whenever the stream reports something. The events
  // are read once; after that the stream appends them, and they are read
  // again only after the stream was down.
  const discussion = useAsync((c) => c.discussion(project, id), [project, id, live.revision]);
  const events = useAsync((c) => c.events(project, id), [project, id, live.resync]);
  const [arrived, setArrived] = useState<Event[]>([]);
  const [liveDiagnostics, setLiveDiagnostics] = useState<Diagnostic[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [focus, setFocus] = useState<string | null>(entry);
  const [unseen, setUnseen] = useState(0);
  const atBottom = useRef(true);

  useEffect(() => setFocus(entry), [entry]);

  useEffect(
    () =>
      live.listen((m) => {
        if (m.type === "entry" && m.event.discussion === id) {
          setArrived((a) => [...a, m.event]);
        } else if (m.type === "diagnostic" && m.diagnostic.discussion === id) {
          const { discussion: _, ...diagnostic } = m.diagnostic;
          setLiveDiagnostics((ds) => [...ds, diagnostic]);
        }
      }),
    [live.listen, id],
  );

  // Whether the person is reading the end of the conversation: new entries
  // then scroll into view; otherwise a pill says they are there.
  useEffect(() => {
    const main = document.getElementById("main");
    if (main === null) return;
    const onScroll = () => {
      atBottom.current = nearBottom(main);
      if (atBottom.current) setUnseen(0);
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => main.removeEventListener("scroll", onScroll);
  }, []);

  const orchestrator = discussion.state === "ok" ? (orchestratorOf(discussion.value.roster)?.name ?? "all") : "all";
  const current = draft ?? emptyDraft(orchestrator);

  useEffect(() => {
    if (focus === null || events.state !== "ok" || tab !== "conversation") return;
    const el = document.getElementById(`entry-${focus}`);
    if (el !== null && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus, events.state, tab]);

  const all = useMemo(() => mergeEvents(events.state === "ok" ? events.value : [], arrived), [events, arrived]);
  const byId = useMemo(() => new Map(all.map((e) => [e.id, e])), [all]);

  // When the stream appends, follow the end if the person was at it.
  const count = useRef<number | null>(null);
  const shownTab = useRef<SessionTab | null>(null);
  useLayoutEffect(() => {
    if (events.state !== "ok") return;
    const before = count.current;
    count.current = all.length;
    const main = document.getElementById("main");
    // Only the conversation grows with the stream: the other tabs stay where
    // the person is reading.
    if (tab !== "conversation") {
      shownTab.current = tab;
      setUnseen(0);
      return;
    }
    if (before === null || shownTab.current !== tab) {
      shownTab.current = tab;
      if (main !== null) atBottom.current = nearBottom(main);
      return;
    }
    if (all.length <= before) return;
    if (atBottom.current && main !== null) {
      main.scrollTop = main.scrollHeight;
    } else {
      setUnseen((n) => n + all.length - before);
    }
  }, [all.length, events.state, tab]);

  if (discussion.state === "loading" || events.state === "loading") {
    return <Workspace title="Roster"><Loading /></Workspace>;
  }
  if (discussion.state === "error") return <Workspace title="Roster"><Failed error={discussion.error} /></Workspace>;
  if (events.state === "error") return <Workspace title="Roster"><Failed error={events.error} /></Workspace>;

  const d = discussion.value;
  const state = { id: d.id, layout: d.layout, participants: d.roster, last_entry_at: d.last_entry_at, waiting_on: d.waiting_on };
  const diagnostics = mergeDiagnostics(d.diagnostics, liveDiagnostics);
  const streamError = live.errors.find((e) => e.discussion === id || e.discussion === null);

  function toEnd() {
    const main = document.getElementById("main");
    if (main !== null) {
      if (typeof main.scrollTo === "function") main.scrollTo({ top: main.scrollHeight, behavior: "smooth" });
      else main.scrollTop = main.scrollHeight;
    }
    setUnseen(0);
  }
  const shown = applyFilter(all, filter, person);
  const last = all[all.length - 1];
  const today = last === undefined ? null : day(last.at);
  const waiting = new Set(person === null ? [] : waitingOn(all, person).map((e) => e.id));
  const addressees = [...d.roster.filter((m) => m.name.toLowerCase() !== person?.toLowerCase()).map((m) => m.name), "all"];
  const answerable = all.filter((e) => e.line === "agent").reverse();

  function reply(ev: Event) {
    setDraft({ ...current, to: memberName(d.roster, ev.author), re: ev.id });
    window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus());
  }

  async function send(dr: Draft) {
    if (person === null) return;
    await client.postFeedback(project, id, {
      author: person,
      to: [dr.to],
      re: dr.re,
      kind: dr.kind,
      subject: dr.subject.trim(),
      body: dr.body.trim(),
    });
    setDraft(null);
    changed();
  }

  const tabHref = (t: SessionTab) => hrefFor({ screen: "session", project, id, entry: null, tab: t });

  return (
    <Workspace title="Roster" panel={<Roster project={project} discussion={d} events={all} person={person} />}>
      <div className="session">
        <header className="session__head">
          <div className="session__title">
            <a className="session__crumb muted" href={hrefFor({ screen: "sessions", project })}>
              Sessions
            </a>
            <h1>{d.title ?? d.id}</h1>
            {d.title !== null && <span className="muted small">{d.id}</span>}
          </div>
          {d.goal !== null && (
            <p className="session__goal">
              <span className="muted">Goal:</span> {d.goal}
            </p>
          )}
          {(diagnostics.length > 0 || streamError !== undefined) && (
            <div className="banner banner--warning" role="status" aria-label="Protocol">
              <strong>Protocol</strong>
              <ul>
                {diagnostics.map((x, i) => (
                  <li key={i}>{x.message}</li>
                ))}
                {streamError !== undefined && <li>The session cannot be read: {streamError.error}</li>}
              </ul>
            </div>
          )}
          <div className="session__bar">
            <nav className="tabs" aria-label="Session views">
              <a className={`tabs__tab${tab === "status" ? " is-current" : ""}`} href={tabHref("status")} aria-current={tab === "status" ? "page" : undefined}>
                Status
              </a>
              <a className={`tabs__tab${tab === "conversation" ? " is-current" : ""}`} href={tabHref("conversation")} aria-current={tab === "conversation" ? "page" : undefined}>
                Conversation
              </a>
              <a className={`tabs__tab${tab === "summary" ? " is-current" : ""}`} href={tabHref("summary")} aria-current={tab === "summary" ? "page" : undefined}>
                Summary
              </a>
              <a className={`tabs__tab${tab === "plan" ? " is-current" : ""}`} href={tabHref("plan")} aria-current={tab === "plan" ? "page" : undefined}>
                Plan
              </a>
            </nav>
            {tab === "conversation" && (
              <label className="filter">
                <span className="muted">filter</span>
                <select aria-label="Filter entries" value={filter} onChange={(e) => setFilter(parseFilter(e.target.value))}>
                  <option value="all">all</option>
                  {person !== null && <option value="me">addressed to me</option>}
                  <option value="line:agent">agent line</option>
                  <option value="line:human">human line</option>
                  {d.roster.map((m) => (
                    <option key={m.name} value={`who:${m.name.toLowerCase()}`}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </header>

        {tab === "status" && (
          <div className="screen status">
            <SessionsStatus project={project} scope="session" sessions={[state]} events={all} onWritten={(more) => setArrived((a) => [...a, ...more])} />
          </div>
        )}
        {tab === "conversation" && (
          <>
            <ol className="conversation" aria-label="Conversation">
              {shown.length === 0 && <li className="muted conversation__empty">No entries match the filter.</li>}
              {shown.map((ev) => (
                <li key={ev.id} className={`conversation__row conversation__row--${ev.line}`}>
                  <EntryCard
                    event={ev}
                    answers={ev.re === null ? null : (byId.get(ev.re) ?? null)}
                    today={today}
                    highlighted={focus === ev.id}
                    onJump={(target) => setFocus(target)}
                    onReply={ev.line === "agent" ? reply : undefined}
                  />
                  {waiting.has(ev.id) && <span className="waiting-flag">waiting on you</span>}
                </li>
              ))}
            </ol>
            <div className="session__composer">
              {unseen > 0 && (
                <button type="button" className="new-entries" onClick={toEnd}>
                  {unseen === 1 ? "1 new entry" : `${unseen} new entries`} ↓
                </button>
              )}
              {d.layout === "legacy" ? (
                <p className="muted">This session is in the older layout, without feedback/, so feedback cannot be written to it.</p>
              ) : person === null ? (
                <SetNamePrompt />
              ) : (
                <Composer draft={current} onChange={setDraft} onSend={send} addressees={addressees} answerable={answerable} writesAs={person} />
              )}
            </div>
          </>
        )}
        {tab === "summary" && (
          <article className="document">
            <p className="document__path muted">summary.hmd · kept by {orchestratorOf(d.roster)?.name ?? "the orchestrator"}</p>
            {d.summary === null ? <p className="muted">This session has no summary.hmd.</p> : <Markdown source={d.summary} />}
          </article>
        )}
        {tab === "plan" && (
          <article className="document">
            {d.plan === null ? (
              <p className="muted">This session has no plan.hmd.</p>
            ) : (
              <>
                <p className="document__path muted">plan.hmd</p>
                <Markdown source={d.plan} />
              </>
            )}
          </article>
        )}
      </div>
    </Workspace>
  );
}
