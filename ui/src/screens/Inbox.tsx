import { useState } from "react";
import type { TabClient } from "../api/client";
import { orchestratorOf, waitingOnList } from "../api/derive";
import { isNameUnset } from "../api/errors";
import type { InboxItem as Item } from "../api/types";
import { Composer, type Draft } from "../components/Composer";
import { useApp, useAsync } from "../lib/app";
import { day, displayName, entryName, preview, shortSession, when } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading, SetNamePrompt } from "./common";

function InboxItem({ project, item, today }: { project: string; item: Item; today: string | null }) {
  const { client, person, changed } = useApp();
  const [draft, setDraft] = useState<Draft | null>(null);
  const author = displayName(item.author);
  const open = hrefFor({ screen: "session", project, id: item.discussion, entry: item.id, tab: "conversation" });

  async function send(d: Draft) {
    if (person === null) return;
    await client.postFeedback(project, item.discussion, {
      author: person,
      to: [d.to],
      re: item.id,
      kind: d.kind,
      subject: d.subject.trim(),
      body: d.body.trim(),
    });
    setDraft(null);
    changed();
  }

  return (
    <li className="inbox-item" data-id={item.id}>
      <div className="inbox-item__row">
        <a className="inbox-item__open" href={open}>
          <span className="inbox-item__meta">
            <span className="inbox-item__session">{shortSession(item.discussion)}</span>
            <span>·</span>
            <span className="inbox-item__author">{author}</span>
            <span>·</span>
            <span className="inbox-item__time">{when(item.at, today)}</span>
          </span>
          <span className="inbox-item__subject">{item.subject}</span>
          <span className="inbox-item__preview muted">{preview(item.body)}</span>
        </a>
        {draft === null && (
          <button
            type="button"
            className="button button--small"
            onClick={() => setDraft({ to: author, re: item.id, kind: "decision", subject: "", body: "" })}
            aria-label={`Reply to ${entryName(item)}`}
          >
            Reply
          </button>
        )}
      </div>
      {draft !== null && person !== null && (
        <Composer
          draft={draft}
          onChange={setDraft}
          onSend={send}
          addressees={[author]}
          answerable={[item]}
          writesAs={person}
          fixedAddress
          onCancel={() => setDraft(null)}
        />
      )}
    </li>
  );
}

/** A session summary's *Waiting on* list. */
interface SummaryList {
  discussion: string;
  author: string;
  items: string[];
}

/**
 * Each session's *Waiting on* list, read from its summary: the API serves
 * the summaries but not the lists, so each session is read for its summary.
 */
async function summaryLists(client: TabClient, project: string): Promise<SummaryList[]> {
  const sessions = await client.discussions(project);
  const details = await Promise.all(sessions.map((s) => client.discussion(project, s.id)));
  return details
    .map((d) => ({ discussion: d.id, author: orchestratorOf(d.roster)?.name ?? "the orchestrator", items: waitingOnList(d.summary) }))
    .filter((l) => l.items.length > 0);
}

/** What is waiting on the person, across the project's sessions. */
export function Inbox({ project }: { project: string }) {
  const inbox = useAsync((c) => c.projectInbox(project), [project]);
  const lists = useAsync((c) => summaryLists(c, project), [project]);

  return (
    <Workspace title="Inbox">
      <div className="screen">
        <header className="screen__head">
          <h1>Waiting on you</h1>
        </header>
        <section className="inbox-section" aria-labelledby="from-summaries">
          <h2 id="from-summaries" className="section-title">
            From the summaries
          </h2>
          {lists.state === "loading" && <Loading />}
          {lists.state === "error" && <Failed error={lists.error} />}
          {lists.state === "ok" &&
            (lists.value.length === 0 ? (
              <p className="muted">No summary lists anything waiting on you.</p>
            ) : (
              <ul className="summary-waiting">
                {lists.value.map((w) => (
                  <li key={w.discussion}>
                    <a href={hrefFor({ screen: "session", project, id: w.discussion, entry: null, tab: "summary" })} className="summary-waiting__source">
                      {shortSession(w.discussion)} · {w.author}
                    </a>
                    <ol>
                      {w.items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ol>
                  </li>
                ))}
              </ul>
            ))}
        </section>
        <section className="inbox-section" aria-labelledby="addressed">
          <h2 id="addressed" className="section-title">
            Addressed to you {inbox.state === "ok" && <span className="section-title__count">· {inbox.value.length}</span>}
          </h2>
          {inbox.state === "loading" && <Loading />}
          {inbox.state === "error" && (isNameUnset(inbox) ? <SetNamePrompt /> : <Failed error={inbox.error} />)}
          {inbox.state === "ok" &&
            (inbox.value.length === 0 ? (
              <p className="muted">Nothing is waiting on you here.</p>
            ) : (
              <ul className="inbox-list">
                {inbox.value.map((item) => (
                  <InboxItem key={item.id} project={project} item={item} today={day(inbox.value[0]?.at ?? item.at)} />
                ))}
              </ul>
            ))}
        </section>
      </div>
    </Workspace>
  );
}
