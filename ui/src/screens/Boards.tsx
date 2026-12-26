import { useEffect, useMemo, useState, type DragEvent } from "react";
import { splitFrontmatter } from "../api/derive";
import { errorMessage } from "../api/errors";
import type { Board, BoardCheck, BoardColumn, BoardIssue } from "../api/types";
import { Markdown } from "../components/Markdown";
import { NewSession, type SessionDraft } from "../components/NewSession";
import { useApp, useAsync } from "../lib/app";
import { hrefFor, navigate } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

// Boards: the cards typed as issues, as TAB-0011 specifies. The cards are the
// only state. The one thing this screen writes is a move: the column and the
// priority in the issue's card. Anything else about an issue is changed by
// editing its card, which Knowledge does.

/** The tone of a column, by the names the Kanban convention gives; any other column is plain. */
type Tone = "backlog" | "todo" | "doing" | "done" | "plain";

function toneOf(column: string): Tone {
  switch (column.toLowerCase()) {
    case "backlog":
    case "todo":
    case "doing":
    case "done":
      return column.toLowerCase() as Tone;
    default:
      return "plain";
  }
}

/** The badge a check puts on a card: a few words. */
export function checkLabel(check: BoardCheck): string {
  switch (check.kind) {
    case "broken-type":
      return "broken card";
    case "number-mismatch":
      return `heading says ${check.heading}`;
    case "duplicate-id":
      return "duplicate id";
  }
}

/** What a check means, in a sentence. */
export function checkSentence(check: BoardCheck, issue: BoardIssue): string {
  switch (check.kind) {
    case "broken-type":
      return `Not a TabKanbanCard: ${check.problem}.`;
    case "number-mismatch":
      return `The card's heading is numbered ${check.heading}, and its file name ${issue.id}.`;
    case "duplicate-id":
      return `Another issue on this board has the id ${issue.id}.`;
  }
}

function CheckBadge({ check, issue }: { check: BoardCheck; issue: BoardIssue }) {
  return (
    <span className={`board-flag${check.kind === "number-mismatch" ? " board-flag--warn" : " board-flag--severe"}`} title={checkSentence(check, issue)}>
      {checkLabel(check)}
    </span>
  );
}

/** One badge for each kind of check: the panel lists every problem. */
function badges(checks: readonly BoardCheck[]): BoardCheck[] {
  return checks.filter((c, at) => checks.findIndex((o) => o.kind === c.kind) === at);
}

// Filtering: a view of the board, never written anywhere.

interface Filter {
  text: string;
  related: string;
  archived: boolean;
  checkedOnly: boolean;
}

const NO_FILTER: Filter = { text: "", related: "", archived: false, checkedOnly: false };

function matches(issue: BoardIssue, filter: Filter): boolean {
  if (issue.archived && !filter.archived) return false;
  if (filter.checkedOnly && issue.checks.length === 0) return false;
  if (filter.related !== "" && !issue.related.some((r) => r.label === filter.related)) return false;
  const text = filter.text.trim().toLowerCase();
  if (text === "") return true;
  return [issue.id, issue.title, issue.summary ?? "", issue.card].some((s) => s.toLowerCase().includes(text));
}

function allIssues(board: Board): BoardIssue[] {
  return board.columns.flatMap((c) => c.issues);
}

function relatedLabels(board: Board): string[] {
  return [...new Set(allIssues(board).flatMap((i) => i.related.map((r) => r.label)))].sort((a, b) => a.localeCompare(b));
}

// Moving an issue: dragged on the board, or from its panel.

/** Where a dragged issue would land: above `before`, or at the end of the column. */
interface Drop {
  column: string;
  before: string | null;
}

/** An issue being dragged, and what a lane needs to take it. */
interface Dragging {
  issue: BoardIssue | null;
  drop: Drop | null;
  start: (issue: BoardIssue) => void;
  over: (drop: Drop | null) => void;
  finish: () => void;
  end: () => void;
}

type MoveTo = (issue: BoardIssue, from: string, to: Drop) => void;

/** Why `issue` cannot change column, or null when it can. The server refuses the same. */
function fixedReason(issue: BoardIssue): string | null {
  if (issue.archived) return "Archived: its file is moved out of archive/ before it changes column.";
  return null;
}

/** The id of the issue after `id` in its column, hidden ones included; null at the end. */
function idAfter(column: BoardColumn, id: string): string | null {
  return column.issues[column.issues.findIndex((i) => i.id === id) + 1]?.id ?? null;
}

// The board

function IssueCard({ issue, column, board, project, selected, dragging }: { issue: BoardIssue; column: BoardColumn; board: Board; project: string; selected: boolean; dragging: Dragging }) {
  const tone = toneOf(column.name);
  return (
    <a
      className={`issue-card issue-card--${tone}${selected ? " is-selected" : ""}${issue.checks.length > 0 ? " has-checks" : ""}${dragging.issue === issue ? " is-dragging" : ""}`}
      href={hrefFor({ screen: "boards", project, board: board.path, issue: issue.id })}
      aria-current={selected ? "true" : undefined}
      data-testid={`issue-${issue.id}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", issue.id);
        dragging.start(issue);
      }}
      onDragEnd={dragging.end}
    >
      <span className="issue-card__top">
        <span className="issue-id">{issue.id}</span>
        <span className="issue-card__flags">
          {issue.archived && <span className="board-flag">archived</span>}
          {badges(issue.checks).map((c) => (
            <CheckBadge key={c.kind} check={c} issue={issue} />
          ))}
        </span>
      </span>
      <span className="issue-card__title">{issue.title}</span>
      {issue.summary !== null && <span className="issue-card__summary">{issue.summary}</span>}
      {(issue.related.length > 0 || issue.opened !== null) && (
        <span className="issue-card__foot">
          {issue.related.map((r) => (
            <span key={r.raw} className="issue-card__related">
              {r.label}
            </span>
          ))}
          {issue.opened !== null && <span className="issue-card__opened">opened {issue.opened}</span>}
        </span>
      )}
    </a>
  );
}

function Lane({ column, board, project, filter, selected, dragging }: { column: BoardColumn; board: Board; project: string; filter: Filter; selected: string | null; dragging: Dragging }) {
  const shown = column.issues.filter((i) => matches(i, filter));
  const archivedHidden = filter.archived ? 0 : column.issues.filter((i) => i.archived).length;
  const tone = toneOf(column.name);
  const own = dragging.issue !== null && column.issues.includes(dragging.issue);
  const takes = dragging.issue !== null && (own ? column.prioritized : column.declared && fixedReason(dragging.issue) === null);
  const drop = takes && dragging.drop?.column === column.name ? dragging.drop : null;
  // The line that shows where it lands; below the last card when the issue it goes above is hidden.
  const markAt = drop === null ? null : shown.some((i) => i.id === drop.before) ? drop.before : "end";

  const over = (e: DragEvent, place: string | null) => {
    if (!takes) return;
    // A column with no priorities keeps its own order.
    const before = column.prioritized ? place : null;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    dragging.over({ column: column.name, before });
  };
  /** Above the card in its upper half, below it in its lower half. */
  const overCard = (e: DragEvent, issue: BoardIssue) => {
    const box = e.currentTarget.getBoundingClientRect();
    over(e, e.clientY < box.top + box.height / 2 ? issue.id : idAfter(column, issue.id));
  };

  return (
    <section
      className={`board-lane board-lane--${tone}${drop !== null ? " is-target" : ""}${dragging.issue !== null && !takes ? " is-closed" : ""}`}
      onDragOver={(e) => over(e, null)}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) dragging.over(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (takes) dragging.finish();
      }}
      aria-label={`${column.name}, ${shown.length} ${shown.length === 1 ? "issue" : "issues"}`}
    >
      <header className="board-lane__head" title={column.description}>
        <span className="board-lane__name">{column.name}</span>
        <span className="board-lane__count">{shown.length}</span>
        {!column.declared && <span className="board-flag board-flag--warn">no such column</span>}
      </header>
      {column.description !== "" && <p className="board-lane__description">{column.description}</p>}
      <ol className="board-lane__body">
        {shown.map((i) => (
          <li key={i.card} className={markAt === i.id ? "drop-above" : undefined} onDragOver={(e) => overCard(e, i)}>
            <IssueCard issue={i} column={column} board={board} project={project} selected={selected === i.id} dragging={dragging} />
          </li>
        ))}
        {shown.length === 0 && <li className="board-lane__empty">No issues.</li>}
        {markAt === "end" && <li className="drop-end" aria-hidden="true" />}
      </ol>
      {archivedHidden > 0 && (
        <p className="board-lane__more muted small">
          {archivedHidden} archived {archivedHidden === 1 ? "issue" : "issues"} hidden
        </p>
      )}
    </section>
  );
}

function Toolbar({ board, filter, setFilter }: { board: Board; filter: Filter; setFilter: (f: Filter) => void }) {
  const labels = relatedLabels(board);
  const issues = allIssues(board);
  const archived = issues.filter((i) => i.archived).length;
  const checked = issues.filter((i) => i.checks.length > 0).length;
  return (
    <div className="board-toolbar" role="search">
      <input
        type="search"
        className="board-toolbar__text"
        placeholder="Filter by id, title or summary"
        aria-label="Filter issues"
        value={filter.text}
        onChange={(e) => setFilter({ ...filter, text: e.target.value })}
      />
      {labels.length > 0 && (
        <label className="board-toolbar__field">
          <span>Related</span>
          <select value={filter.related} onChange={(e) => setFilter({ ...filter, related: e.target.value })}>
            <option value="">any</option>
            {labels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
      )}
      {archived > 0 && (
        <label className="board-toolbar__check">
          <input type="checkbox" checked={filter.archived} onChange={(e) => setFilter({ ...filter, archived: e.target.checked })} />
          Archived ({archived})
        </label>
      )}
      {checked > 0 && (
        <label className="board-toolbar__check">
          <input type="checkbox" checked={filter.checkedOnly} onChange={(e) => setFilter({ ...filter, checkedOnly: e.target.checked })} />
          Only with checks ({checked})
        </label>
      )}
    </div>
  );
}

// The context panel: the board's columns, or the selected issue.

function BoardPanel({ board }: { board: Board }) {
  const issues = allIssues(board);
  const checked = issues.filter((i) => i.checks.length > 0).length;
  return (
    <div className="board-panel">
      <h3 className="panel-heading">Columns</h3>
      <dl className="board-panel__columns">
        {board.columns.map((c) => (
          <div key={c.name} className={`board-panel__column board-panel__column--${toneOf(c.name)}`}>
            <dt>
              {c.name} <span className="muted">{c.issues.length}</span>
            </dt>
            <dd>{c.description}</dd>
          </div>
        ))}
      </dl>
      <h3 className="panel-heading">Checks</h3>
      <p className="small">
        {checked === 0
          ? "Every issue's card is in order."
          : `${checked} ${checked === 1 ? "issue has" : "issues have"} something wrong in the card.`}
      </p>
      <h3 className="panel-heading">Source</h3>
      <p className="small">
        Read from the cards in <code>{board.path}</code> that are typed <code>TabKanbanCard</code>, as they are on disk. Order in a column is priority, highest first.
        Drag an issue to move it; its card changes, for you to commit.
      </p>
    </div>
  );
}

/** Moves the selected issue without dragging: to another column, or up and down its own. */
function MoveControls({ board, issue, column, busy, onMove }: { board: Board; issue: BoardIssue; column: BoardColumn; busy: boolean; onMove: MoveTo }) {
  const fixed = fixedReason(issue);
  const at = column.issues.indexOf(issue);
  const above = column.issues[at - 1];
  const below = column.issues[at + 1];
  return (
    <>
      <select
        aria-label="Column"
        className={`issue-panel__column issue-panel__column--${toneOf(column.name)}`}
        value={column.name}
        disabled={busy || fixed !== null}
        title={fixed ?? undefined}
        onChange={(e) => onMove(issue, column.name, { column: e.target.value, before: null })}
      >
        {board.columns
          .filter((c) => c.declared || c === column)
          .map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
      </select>
      <button
        type="button"
        className="button button--small"
        aria-label="Raise priority"
        title="Raise priority"
        disabled={busy || !column.prioritized || above === undefined}
        onClick={() => above !== undefined && onMove(issue, column.name, { column: column.name, before: above.id })}
      >
        ↑
      </button>
      <button
        type="button"
        className="button button--small"
        aria-label="Lower priority"
        title="Lower priority"
        disabled={busy || !column.prioritized || below === undefined}
        onClick={() => below !== undefined && onMove(issue, column.name, { column: column.name, before: idAfter(column, below.id) })}
      >
        ↓
      </button>
    </>
  );
}

interface IssuePanelProps {
  project: string;
  board: Board;
  issue: BoardIssue;
  lane: BoardColumn;
  busy: boolean;
  onMove: MoveTo;
  onStartSession: () => void;
}

function IssuePanel({ project, board, issue, lane, busy, onMove, onStartSession }: IssuePanelProps) {
  const card = useAsync((c) => c.card(project, issue.card), [project, issue.card]);
  const close = hrefFor({ screen: "boards", project, board: board.path, issue: null });
  return (
    <div className="issue-panel">
      <div className="issue-panel__head">
        <span className="issue-id issue-id--large">{issue.id}</span>
        <a className="issue-panel__close small" href={close}>
          Back to the board
        </a>
      </div>
      <h2 className="issue-panel__title">{issue.title}</h2>
      <dl className="issue-panel__facts">
        <dt>Column</dt>
        <dd>
          <MoveControls board={board} issue={issue} column={lane} busy={busy} onMove={onMove} />
          {issue.archived && <span className="board-flag">archived</span>}
        </dd>
        {issue.opened !== null && (
          <>
            <dt>Opened</dt>
            <dd>{issue.opened}</dd>
          </>
        )}
        <dt>File</dt>
        <dd>
          <code>{issue.card}</code>
        </dd>
        {issue.related.length > 0 && (
          <>
            <dt>Related</dt>
            <dd>
              <ul className="issue-panel__related">
                {issue.related.map((r) => (
                  <li key={r.raw}>
                    {r.card === null ? <span title={r.raw}>{r.label}</span> : <a href={hrefFor({ screen: "knowledge", project, path: r.card })}>{r.label}</a>}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
      <p>
        <button type="button" className="button button--small" onClick={onStartSession}>
          Start a session on this issue
        </button>
      </p>
      {issue.checks.length > 0 && (
        <div className="issue-panel__checks" role="note">
          <h3 className="panel-heading">Checks</h3>
          <ul>
            {issue.checks.map((c) => (
              <li key={c.kind === "broken-type" ? c.problem : c.kind}>{checkSentence(c, issue)}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="small">
        <a href={hrefFor({ screen: "knowledge", project, path: issue.card })}>Open the card in Knowledge</a> to change it.
      </p>
      <div className="issue-panel__card">
        {card.state === "loading" && <Loading />}
        {card.state === "error" && <Failed error={card.error} />}
        {card.state === "ok" && (
          <Markdown
            source={splitFrontmatter(card.value.source).body}
            cardPath={card.value.path}
            references={card.value.references}
            cardHref={(p) => hrefFor({ screen: "knowledge", project, path: p })}
          />
        )}
      </div>
    </div>
  );
}

// The section

function find(board: Board, id: string | null): { issue: BoardIssue; column: BoardColumn } | null {
  if (id === null) return null;
  for (const column of board.columns) {
    const issue = column.issues.find((i) => i.id === id);
    if (issue !== undefined) return { issue, column };
  }
  return null;
}

/** The longest slug the server takes. */
const MAX_SLUG = 60;

/** What a session on `issue` starts with, for the person to change. */
export function sessionDraft(issue: BoardIssue): SessionDraft {
  const slug = `${issue.id} ${issue.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, "");
  return {
    slug,
    title: issue.title,
    goal: `Work on issue ${issue.id}, ${issue.title}.${issue.summary === null ? "" : ` ${issue.summary}`}`,
  };
}

/** Boards: every board of the project, one at a time, with the selected issue beside it. */
export function Boards({ project, board: boardPath, issue: issueId }: { project: string; board: string | null; issue: string | null }) {
  const boards = useAsync((c) => c.boards(project), [project]);
  const { client, changed } = useApp();
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [dragged, setDragged] = useState<BoardIssue | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [busy, setBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  /** The new session's form: closed, or open with what it starts with. */
  const [draft, setDraft] = useState<SessionDraft | null>(null);

  const current = boards.state === "ok" ? (boards.value.find((b) => b.path === boardPath) ?? boards.value[0] ?? null) : null;
  const selected = useMemo(() => (current === null ? null : find(current, issueId)), [current, issueId]);

  useEffect(() => {
    if (selected === null || current === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") navigate({ screen: "boards", project, board: current.path, issue: null });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selected, current, project]);

  if (boards.state === "loading") return <Workspace title="Board"><Loading /></Workspace>;
  if (boards.state === "error") return <Workspace title="Board"><Failed error={boards.error} /></Workspace>;

  const newSession = draft === null && (
    <button type="button" className="button button--primary" onClick={() => setDraft({})}>
      New session
    </button>
  );
  const sessionForm = draft !== null && <NewSession key={draft.slug ?? ""} project={project} initial={draft} onClose={() => setDraft(null)} />;

  if (current === null) {
    return (
      <Workspace title="Board">
        <div className="screen boards">
          <header className="screen__head screen__head--actions">
            <div>
              <h1>Boards</h1>
              <p className="muted" role="note">
                This project has no board: no card of its vault is typed as an issue. An issue is a card whose frontmatter says{" "}
                <code>type: TabKanbanCard</code>, with a <code>column</code>, a <code>priority</code> and the date it was <code>opened</code>, kept in a folder such as{" "}
                <code>issues/</code>.
              </p>
            </div>
            {newSession}
          </header>
          {sessionForm}
        </div>
      </Workspace>
    );
  }

  const move: MoveTo = (issue, from, to) => {
    const at = current.columns.find((c) => c.name === from);
    if (busy || at === undefined) return;
    // Dropped where it was: nothing to write.
    if (to.column === from && (to.before === issue.id || to.before === idAfter(at, issue.id))) return;
    setBusy(true);
    setMoveError(null);
    client
      .moveIssue(project, { board: current.path, issue: issue.id, from, to: to.column, before: to.before })
      .catch((err: unknown) => setMoveError(`Issue ${issue.id} was not moved: ${errorMessage(err)}`))
      .finally(() => {
        setBusy(false);
        // Read again either way: a refusal often means the files changed.
        changed();
      });
  };
  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };
  const dragging: Dragging = {
    issue: dragged,
    drop,
    start: setDragged,
    over: (next) => setDrop((was) => (was?.column === next?.column && was?.before === next?.before ? was : next)),
    finish: () => {
      const from = current.columns.find((c) => dragged !== null && c.issues.includes(dragged));
      if (dragged !== null && drop !== null && from !== undefined) move(dragged, from.name, drop);
      endDrag();
    },
    end: endDrag,
  };

  const all = boards.value;
  const issues = allIssues(current);
  const panel =
    selected === null ? (
      <BoardPanel board={current} />
    ) : (
      <IssuePanel key={selected.issue.id} project={project} board={current} issue={selected.issue} lane={selected.column} busy={busy} onMove={move} onStartSession={() => setDraft(sessionDraft(selected.issue))} />
    );

  return (
    <Workspace title={selected === null ? "Board" : `Issue ${selected.issue.id}`} panel={panel} picked={selected !== null}>
      <div className="screen boards">
        <header className="screen__head screen__head--actions">
          <div>
            <h1>{current.title}</h1>
            <p className="muted">
              <code className="boards__path">{current.path}</code> · {issues.length} {issues.length === 1 ? "issue" : "issues"}
            </p>
          </div>
          {newSession}
        </header>
        {sessionForm}
        {moveError !== null && (
          <p className="board-problems" role="alert">
            {moveError}
          </p>
        )}
        {all.length > 1 && (
          <nav className="tabs" aria-label="Boards">
            {all.map((b) => (
              <a
                key={b.path}
                className={`tabs__tab${b.path === current.path ? " is-current" : ""}`}
                href={hrefFor({ screen: "boards", project, board: b.path, issue: null })}
                aria-current={b.path === current.path ? "page" : undefined}
              >
                {b.path}
              </a>
            ))}
          </nav>
        )}
        {current.problems.length > 0 && (
          <ul className="board-problems" role="alert">
            {current.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {issueId !== null && selected === null && (
          <p className="board-problems" role="note">
            No issue {issueId} on {current.path}.
          </p>
        )}
        {current.columns.length > 0 && (
          <>
            <Toolbar board={current} filter={filter} setFilter={setFilter} />
            <div className="board-lanes" style={{ gridTemplateColumns: `repeat(${current.columns.length}, minmax(14rem, 1fr))` }}>
              {current.columns.map((c) => (
                <Lane key={c.name} column={c} board={current} project={project} filter={filter} selected={selected?.issue.id ?? null} dragging={dragging} />
              ))}
            </div>
          </>
        )}
      </div>
    </Workspace>
  );
}
