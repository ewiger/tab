import { useMemo, useState } from "react";
import type { Board, BoardIssue } from "../api/types";
import { useAsync } from "../lib/app";
import { hrefFor, navigate, type LayoutId } from "../lib/router";
import { Failed, Loading } from "../screens/common";
import { Workspace } from "../shell/ContextPanel";
import { Chat } from "./Chat";

// How the editor, the chat and the board could share one screen. The board is
// read from the project. The chat is the orchestrator's. The editor is a stand-in, and says so.

const LAYOUTS: { id: LayoutId; name: string; about: string }[] = [
  { id: "stage", name: "Stage and chat", about: "One thing at a time, large, and the chat always beside it. What Tab shows while it speaks appears on the stage. Recommended." },
  { id: "columns", name: "Three columns", about: "The board, the editor and the chat, all in view at once, each narrower." },
  { id: "chat", name: "Chat first", about: "The conversation in the middle, and what it is about at its side." },
];

function openIssues(board: Board): { column: string; issues: BoardIssue[] }[] {
  return board.columns.map((c) => ({ column: c.name, issues: c.issues.filter((i) => !i.archived) })).filter((c) => c.issues.length > 0);
}

function BoardPart({ board, selected, onOpen, list }: { board: Board; selected: string | null; onOpen: (issue: string) => void; list: boolean }) {
  return (
    <section className={`part part--board${list ? " part--list" : ""}`} aria-label="Board">
      <header className="part__head">
        <strong>{board.title}</strong> <span className="muted small">read from the project; click an issue to open its card</span>
      </header>
      <div className="part__lanes">
        {openIssues(board).map((c) => (
          <div key={c.column} className="part__lane">
            <h3 className="panel-heading">
              {c.column} · {c.issues.length}
            </h3>
            {c.issues.map((i) => (
              <button key={i.card} type="button" className={`part__issue${selected === i.id ? " is-current" : ""}`} onClick={() => onOpen(i.id)}>
                <span className="issue-id">{i.id}</span> {i.title}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function EditorPart({ project, issue }: { project: string; issue: BoardIssue | null }) {
  const path = issue?.card ?? null;
  const card = useAsync((c) => (path === null ? Promise.resolve(null) : c.card(project, path)), [project, path]);
  return (
    <section className="part part--editor" aria-label="Editor, a stand-in">
      <header className="part__head">
        <span className="stand-in">stand-in</span> <strong>The editor goes here.</strong> <span className="muted small">You cannot type in it. The text is the real card.</span>
      </header>
      <div className="part__tab">{path ?? "no file open"}</div>
      {card.state === "loading" && <Loading />}
      {card.state === "error" && <Failed error={card.error} />}
      {card.state === "ok" && card.value !== null && (
        <ol className="part__code">
          {card.value.source.split("\n").map((line, i) => (
            <li key={i}>{line === "" ? " " : line}</li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function Layouts({ project, layout, issue }: { project: string; layout: LayoutId; issue: string | null }) {
  const boards = useAsync((c) => c.boards(project), [project]);
  const [stage, setStage] = useState<"board" | "editor">(issue === null ? "board" : "editor");
  const board = boards.state === "ok" ? (boards.value[0] ?? null) : null;
  const selected = useMemo(() => {
    if (board === null) return null;
    const all = board.columns.flatMap((c) => c.issues);
    return all.find((i) => i.id === issue) ?? board.columns.find((c) => c.name === "doing")?.issues[0] ?? all[0] ?? null;
  }, [board, issue]);

  if (boards.state === "loading") return <Workspace title="Layouts"><Loading /></Workspace>;
  if (boards.state === "error") return <Workspace title="Layouts"><Failed error={boards.error} /></Workspace>;

  const openIssue = (id: string) => {
    setStage("editor");
    navigate({ screen: "layouts", project, layout, issue: id });
  };
  const boardPart = (list: boolean) =>
    board === null ? <p className="part muted">This project has no board.</p> : <BoardPart board={board} selected={selected?.id ?? null} onOpen={openIssue} list={list} />;
  const editor = <EditorPart project={project} issue={selected} />;
  const stagePart = (list: boolean) => (
    <div className="stage">
      <div className="stage__tabs" role="group" aria-label="On the stage">
        {(["board", "editor"] as const).map((s) => (
          <button key={s} type="button" className={`tabs__tab${stage === s ? " is-current" : ""}`} aria-pressed={stage === s} onClick={() => setStage(s)}>
            {s === "board" ? "Board" : "Editor"}
          </button>
        ))}
      </div>
      {stage === "board" ? boardPart(list) : editor}
    </div>
  );

  return (
    <Workspace title="Layouts">
      <div className="layouts">
        <nav className="layout-picker" aria-label="Layouts">
          {LAYOUTS.map((l) => (
            <a key={l.id} className={`button${l.id === layout ? " button--primary" : ""}`} href={hrefFor({ screen: "layouts", project, layout: l.id, issue })} aria-current={l.id === layout ? "page" : undefined}>
              {l.name}
            </a>
          ))}
          <p className="muted small">{LAYOUTS.find((l) => l.id === layout)?.about}</p>
        </nav>
        <div className={`layout layout--${layout}`} data-testid="layout">
          {layout === "stage" && (
            <>
              {stagePart(false)}
              <Chat />
            </>
          )}
          {layout === "columns" && (
            <>
              {boardPart(true)}
              {editor}
              <Chat />
            </>
          )}
          {layout === "chat" && (
            <>
              <Chat />
              {stagePart(true)}
            </>
          )}
        </div>
      </div>
    </Workspace>
  );
}
