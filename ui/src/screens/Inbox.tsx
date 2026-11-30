import { useState } from "react";
import type { InboxEntry } from "../api/types";
import { Composer, type Draft } from "../components/Composer";
import { useApp, useAsync } from "../lib/app";
import { day, displayName, entryName, preview, shortSession, when } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

function InboxItem({ project, item, today }: { project: string; item: InboxEntry; today: string | null }) {
  const { client, person, changed } = useApp();
  const ev = item.event;
  const [draft, setDraft] = useState<Draft | null>(null);
  const author = displayName(ev.author);
  const open = hrefFor({ screen: "session", project, id: ev.discussion, entry: ev.id, tab: "conversation" });

  async function send(d: Draft) {
    if (person === null) return;
    await client.postFeedback(project, ev.discussion, {
      author: person.feedback_as,
      to: [d.to],
      re: ev.id,
      kind: d.kind,
      subject: d.subject.trim(),
      body: d.body.trim(),
    });
    setDraft(null);
    changed();
  }

  return (
    <li className="inbox-item" data-id={ev.id}>
      <div className="inbox-item__row">
        <a className="inbox-item__open" href={open}>
          <span className="inbox-item__meta">
            <span className="inbox-item__session">{shortSession(ev.discussion)}</span>
            <span>·</span>
            <span className="inbox-item__author">{author}</span>
            <span>·</span>
            <span className="inbox-item__time">{when(ev.at, today)}</span>
          </span>
          <span className="inbox-item__subject">{ev.subject}</span>
          <span className="inbox-item__preview muted">{preview(ev.body)}</span>
        </a>
        {draft === null && (
          <button type="button" className="button button--small" onClick={() => setDraft({ to: author, re: ev.id, kind: "decision", subject: "", body: "" })} aria-label={`Reply to ${entryName(ev)}`}>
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
          answerable={[ev]}
          writesAs={person.feedback_as}
          fixedAddress
          onCancel={() => setDraft(null)}
        />
      )}
    </li>
  );
}

/** What is waiting on the person, across the project's sessions. */
export function Inbox({ project }: { project: string }) {
  const inbox = useAsync((c) => c.projectInbox(project), [project]);

  return (
    <Workspace title="Inbox">
      <div className="screen">
        <header className="screen__head">
          <h1>Waiting on you</h1>
        </header>
        {inbox.state === "loading" && <Loading />}
        {inbox.state === "error" && <Failed error={inbox.error} />}
        {inbox.state === "ok" && (
          <>
            <section className="inbox-section" aria-labelledby="from-summaries">
              <h2 id="from-summaries" className="section-title">
                From the summaries
              </h2>
              {inbox.value.waiting_on.length === 0 ? (
                <p className="muted">No summary lists anything waiting on you.</p>
              ) : (
                <ul className="summary-waiting">
                  {inbox.value.waiting_on.map((w) => (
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
              )}
            </section>
            <section className="inbox-section" aria-labelledby="addressed">
              <h2 id="addressed" className="section-title">
                Addressed to you <span className="section-title__count">· {inbox.value.entries.length}</span>
              </h2>
              {inbox.value.entries.length === 0 ? (
                <p className="muted">Nothing is waiting on you here.</p>
              ) : (
                <ul className="inbox-list">
                  {inbox.value.entries.map((item) => (
                    <InboxItem key={item.event.id} project={project} item={item} today={day(inbox.value.entries[0]?.event.at ?? item.event.at)} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </Workspace>
  );
}
