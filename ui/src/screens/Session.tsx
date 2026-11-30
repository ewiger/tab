import { useEffect, useMemo, useState } from "react";
import type { DiscussionDetail, Event, Participant } from "../api/types";
import { addressedTo, orchestratorOf, waitingOn, waitingOnList } from "../api/derive";
import { Composer, emptyDraft, type Draft } from "../components/Composer";
import { EntryCard, whoClass } from "../components/EntryCard";
import { Markdown } from "../components/Markdown";
import { useApp, useAsync } from "../lib/app";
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

/** The roster member an author is, matching the file name to the name. */
function memberName(roster: Participant[], author: string): string {
  return roster.find((m) => m.name.toLowerCase() === author.toLowerCase())?.name ?? displayName(author);
}

function Roster({ discussion, events, person }: { discussion: DiscussionDetail; events: Event[]; person: string | null }) {
  const waitingList = waitingOnList(discussion.summary);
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
              </div>
            </li>
          );
        })}
      </ul>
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

/** A session: its conversation, summary and plan, the roster beside them. */
export function Session({ project, id, entry, tab }: Props) {
  const { client, person, changed } = useApp();
  const discussion = useAsync((c) => c.discussion(project, id), [project, id]);
  const events = useAsync((c) => c.events(project, id), [project, id]);
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [focus, setFocus] = useState<string | null>(entry);

  useEffect(() => setFocus(entry), [entry]);

  const orchestrator = discussion.state === "ok" ? (orchestratorOf(discussion.value.roster)?.name ?? "all") : "all";
  const current = draft ?? emptyDraft(orchestrator);

  useEffect(() => {
    if (focus === null || events.state !== "ok" || tab !== "conversation") return;
    const el = document.getElementById(`entry-${focus}`);
    if (el !== null && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus, events.state, tab]);

  const byId = useMemo(() => new Map((events.state === "ok" ? events.value : []).map((e) => [e.id, e])), [events]);

  if (discussion.state === "loading" || events.state === "loading") {
    return <Workspace title="Roster"><Loading /></Workspace>;
  }
  if (discussion.state === "error") return <Workspace title="Roster"><Failed error={discussion.error} /></Workspace>;
  if (events.state === "error") return <Workspace title="Roster"><Failed error={events.error} /></Workspace>;

  const d = discussion.value;
  const all = events.value;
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
    <Workspace title="Roster" panel={<Roster discussion={d} events={all} person={person} />}>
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
          {d.diagnostics.length > 0 && (
            <div className="banner banner--warning" role="status">
              <strong>Protocol</strong>
              <ul>
                {d.diagnostics.map((x, i) => (
                  <li key={i}>{x.message}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="session__bar">
            <nav className="tabs" aria-label="Session views">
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
