import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Markdown } from "../components/Markdown";
import { Composer, useLink } from "./Composer";
import { useGuide } from "./Guide";
import { isRunning, reportWords, type Change, type Item, type Link, type LinkState, type Question, type Report } from "./session";

const STATES: Record<LinkState, string> = {
  absent: "its server does not answer",
  none: "not started",
  starting: "starting…",
  ready: "ready",
  working: "working…",
  waiting: "waits for your answer",
  ended: "ended",
};

export const MODELS = [
  { id: "haiku", name: "small (Haiku)" },
  { id: "sonnet", name: "middle (Sonnet)" },
  { id: "opus", name: "large (Opus)" },
];

/** The one way to start an orchestrator: nothing said or typed does it. */
function StartOrchestrator() {
  const { guide } = useGuide();
  const { view } = useLink();
  const [model, setModel] = useState("haiku");
  const [busy, setBusy] = useState(false);
  const off = busy || view.state === "starting" || view.state === "absent";
  return (
    <span className="chat-start">
      <button
        type="button"
        className="button button--primary"
        disabled={off}
        title="Starts Claude Code with your sign-in, in the folder that dev.sh was given"
        onClick={() => {
          setBusy(true);
          void guide.startOrchestrator(model).finally(() => setBusy(false));
        }}
      >
        {busy || view.state === "starting" ? "Starting…" : "Start an orchestrator"}
      </button>
      <label className="small">
        Model{" "}
        <select value={model} onChange={(e) => setModel(e.target.value)}>
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
    </span>
  );
}

function Diff({ change }: { change: Change }) {
  return (
    <div className="chat-diff">
      <div className="chat-diff__path">{change.path}</div>
      <pre>
        {change.lines.map((l, i) => (
          <span key={i} className={l.startsWith("+") ? "is-new" : l.startsWith("-") ? "is-old" : undefined}>
            {l}
            {"\n"}
          </span>
        ))}
      </pre>
    </div>
  );
}

function Questions({ questions, onAnswer }: { questions: Question[]; onAnswer: (answers: Record<string, string>) => void }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const answerOf = (q: Question) => (own[q.question]?.trim() ? (own[q.question] ?? "").trim() : (picked[q.question] ?? []).join(", "));
  function submit(e: FormEvent) {
    e.preventDefault();
    onAnswer(Object.fromEntries(questions.map((q) => [q.question, answerOf(q)]).filter(([, a]) => a !== "")));
  }
  return (
    <form onSubmit={submit}>
      {questions.map((q) => (
        <fieldset key={q.question} className="chat-question">
          <legend>{q.question}</legend>
          {q.options.map((o) => (
            <label key={o}>
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={q.question}
                checked={(picked[q.question] ?? []).includes(o)}
                onChange={(e) =>
                  setPicked((p) => ({ ...p, [q.question]: q.multiSelect ? (e.target.checked ? [...(p[q.question] ?? []), o] : (p[q.question] ?? []).filter((x) => x !== o)) : [o] }))
                }
              />{" "}
              {o}
            </label>
          ))}
          {q.options.length === 0 && <input type="text" aria-label={q.question} value={own[q.question] ?? ""} onChange={(e) => setOwn((p) => ({ ...p, [q.question]: e.target.value }))} />}
        </fieldset>
      ))}
      <button type="submit" className="button button--small button--primary" disabled={questions.every((q) => answerOf(q) === "")}>
        Answer
      </button>
    </form>
  );
}

function AskCard({ item, link, onError }: { item: Extract<Item, { kind: "ask" }>; link: Link; onError: (e: unknown) => void }) {
  const [sent, setSent] = useState(false);
  const send = (answer: Parameters<Link["answer"]>[1]) => {
    setSent(true);
    link.answer(item.id, answer).catch((e: unknown) => {
      setSent(false);
      onError(e);
    });
  };
  const open = item.answer === null;
  return (
    <section className={`chat-ask${open ? " is-open" : ""}`} aria-label={open ? "A request that waits for you" : "A request, answered"}>
      <strong>{item.questions.length > 0 ? "A question for you" : `${item.name || "A tool"} asks for permission`}</strong>
      <p>{item.title}</p>
      {item.questions.length === 0 && item.detail !== "" && item.change === null && <pre className="chat-detail">{item.detail}</pre>}
      {item.change !== null && <Diff change={item.change} />}
      {open && item.questions.length > 0 && <Questions questions={item.questions} onAnswer={(answers) => send({ answers })} />}
      {open ? (
        <div className="chat-ask__row">
          {item.options.map((o) => (
            <button key={o.id} type="button" className="button button--small" disabled={sent} onClick={() => send({ option: o.id })}>
              {o.label}
            </button>
          ))}
          <span className="muted small">Only a click answers this.</span>
        </div>
      ) : (
        <p className="muted small">{item.answer}</p>
      )}
    </section>
  );
}

function ToolCall({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  return (
    <details className={`chat-tool chat-tool--${item.status}`} open={item.change !== null}>
      <summary>
        <span className="chat-tool__name">{item.name}</span> {item.title === item.name ? "" : item.title} <span className="muted small">{item.status}</span>
      </summary>
      {item.change !== null ? <Diff change={item.change} /> : item.detail !== "" && <pre className="chat-detail">{item.detail}</pre>}
      {item.output !== "" && <pre className="chat-detail">{item.output}</pre>}
    </details>
  );
}

function Stopped({ report, link, onError }: { report: Report; link: Link; onError: (e: unknown) => void }) {
  const [asked, setAsked] = useState(false);
  return (
    <div className={`chat-notice small${report.ok ? "" : " chat-notice--error"}`}>
      {reportWords(report)}{" "}
      {report.detached.length > 0 && !asked && (
        <button
          type="button"
          className="button button--small"
          onClick={() => {
            setAsked(true);
            link.endDetached(report.detached).catch(onError);
          }}
        >
          End {report.detached.length === 1 ? "it" : `these ${report.detached.length}`} too
        </button>
      )}
    </div>
  );
}

/** The conversation: with the orchestrator, and what Tab itself was asked and did. Everything written appears here. */
export function Chat({ onClose }: { onClose?: () => void }) {
  const { guide, state } = useGuide();
  const { link, view } = useLink();
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const low = useRef(true);
  const failed = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const run = (work: Promise<unknown>) => {
    setError(null);
    work.catch(failed);
  };
  const running = isRunning(view.state);

  // Follows the newest words, unless the person has scrolled up to read.
  useEffect(() => {
    if (low.current && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [view.items, view.waiting, state.log, state.sending, state.kept]);

  const show = (i: Item): ReactNode => {
      switch (i.kind) {
        case "user":
          return (
            <p className="part__mine">
              {i.text}
            </p>
          );
        case "text":
          return (
            <div className="chat-text">
              <Markdown source={i.text} />
            </div>
          );
        case "tool":
          return <ToolCall item={i} />;
        case "ask":
          return <AskCard item={i} link={link} onError={failed} />;
        case "stopped":
          return <Stopped report={i.report} link={link} onError={failed} />;
        case "notice":
          return (
            <p className={`chat-notice small chat-notice--${i.level}`}>
              {i.text}
            </p>
          );
      }
  };
  // One thread in the order of time. What the orchestrator says aloud stands there already, as its text.
  const thread = [
    ...view.items.map((i) => ({ key: i.key, at: i.at ?? 0, show: () => show(i) })),
    ...state.log
      .filter((l) => l.who !== "orchestrator")
      .map((l) => ({ key: `tab:${l.id}`, at: l.at, show: () => (l.who === "you" ? <p className="part__mine">{l.text}</p> : <p className="chat-tab">{l.text}</p>) })),
  ].sort((a, b) => a.at - b.at);

  return (
    <section className="part chat" aria-label="Chat with the orchestrator" data-guide>
      <header className="part__head chat__head">
        <span>
          <strong>Orchestrator</strong>{" "}
          <span className="muted small" data-testid="link-state">
            {STATES[view.state]}
            {running && view.model !== null ? ` · ${view.model}` : ""}
          </span>
        </span>
        <span className="chat__actions">
          {(view.state === "working" || view.state === "waiting") && (
            <button type="button" className="button button--small" onClick={() => run(link.stop())} title="Stops what it does now. You can write to it again.">
              Stop
            </button>
          )}
          {running && (
            <button type="button" className="button button--quiet button--small" onClick={() => run(link.end())} title="Ends its process. It can be taken up again.">
              End
            </button>
          )}
          {onClose !== undefined && (
            <button type="button" className="icon-button" aria-label="Close the chat" onClick={onClose}>
              ×
            </button>
          )}
        </span>
      </header>
      <div
        ref={box}
        className="chat__items"
        role="log"
        aria-label="The conversation"
        onScroll={(e) => {
          const b = e.currentTarget;
          low.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60;
        }}
      >
        {thread.map((t) => (
          <Fragment key={t.key}>{t.show()}</Fragment>
        ))}
        {view.waiting.map((w) => (
          <p key={w.id} className="part__mine part__mine--waits">
            {w.text}{" "}
            <span className="small">
              {w.held ? "held, because it was stopped" : "waits until it is ready"}{" "}
              {w.held && running && (
                <button type="button" className="link-button" onClick={() => run(link.release(w.id))}>
                  Send
                </button>
              )}{" "}
              <button type="button" className="link-button" onClick={() => run(link.drop(w.id))}>
                Remove
              </button>
            </span>
          </p>
        ))}
        {state.sending.map((k) => (
          <p key={k.id} className="part__mine part__mine--waits">
            {k.text} <span className="small">sending…</span>
          </p>
        ))}
        {state.kept.map((k) => (
          <p key={k.id} className="part__mine part__mine--waits">
            {k.text}{" "}
            <span className="small">
              {running ? "not sent" : "waits for an orchestrator"}{" "}
              {running && (
                <button type="button" className="link-button" onClick={() => void guide.send(k.id)}>
                  Send
                </button>
              )}{" "}
              <button type="button" className="link-button" onClick={() => guide.drop(k.id)}>
                Remove
              </button>
            </span>
          </p>
        ))}
        {!running && (
          <div className="chat-about">
            {view.state === "absent" ? (
              <p className="small">The orchestrator's server does not answer. Run <code>./dev.sh --voice</code> in Tab's own folder.</p>
            ) : (
              <>
                <StartOrchestrator />
                {view.state === "ended" && view.items.length > 0 && (
                  <button type="button" className="button button--small" onClick={() => run(link.resume(state.mode))}>
                    Go on with this one
                  </button>
                )}
                <p className="small muted">Claude Code, with your sign-in, in the folder that dev.sh was given. What it may do without asking is set below.</p>
              </>
            )}
          </div>
        )}
        {error !== null && (
          <p className="chat-notice chat-notice--error small" role="alert">
            {error}
          </p>
        )}
      </div>
      <Composer />
    </section>
  );
}
