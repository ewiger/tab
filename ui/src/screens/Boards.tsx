import { useEffect, useMemo, useState } from "react";
import { splitFrontmatter } from "../api/derive";
import type { Board, BoardCheck, BoardColumn, BoardIssue } from "../api/types";
import { Markdown } from "../components/Markdown";
import { useAsync } from "../lib/app";
import { hrefFor, navigate } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

// Boards: the project's kanban.yaml boards, as TAB-0011 specifies. The
// files are the only state. This screen reads them and writes nothing; an
// issue is changed by editing its card, which Knowledge does.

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

/** Whether a check is about something missing, rather than two files disagreeing. */
function isSevere(check: BoardCheck): boolean {
  return check.kind === "missing-card" || check.kind === "duplicate-id";
}

/** The badge a check puts on a card: a few words. */
export function checkLabel(check: BoardCheck): string {
  switch (check.kind) {
    case "missing-card":
      return "no card";
    case "no-column-line":
      return "no column line";
    case "column-mismatch":
      return `card says ${check.line}`;
    case "number-mismatch":
      return `heading says ${check.heading}`;
    case "duplicate-id":
      return "duplicate id";
    case "above-last-id":
      return "above last_id";
    case "unquoted-id":
      return "unquoted id";
  }
}

/** What a check means, in a sentence, for the issue in `column` of `board`. */
export function checkSentence(check: BoardCheck, issue: BoardIssue, column: string, board: Board): string {
  switch (check.kind) {
    case "missing-card":
      return `${board.path} lists ${issue.file}, which is not a card of the vault.`;
    case "no-column-line":
      return `The card has no **Column** line; ${board.path} has it in ${column}.`;
    case "column-mismatch":
      return `The card's **Column** line says ${check.line}; ${board.path} has it in ${column}. The two must agree.`;
    case "number-mismatch":
      return `The card's heading is numbered ${check.heading}; ${board.path} gives it the id ${issue.id}.`;
    case "duplicate-id":
      return `Another issue on ${board.path} has the id ${issue.id}.`;
    case "above-last-id":
      return `The id is above the board's last_id, ${check.last_id}.`;
    case "unquoted-id":
      return `The id is not quoted in ${board.path}, so its leading zeros may have been lost.`;
  }
}

function CheckBadge({ check, issue, column, board }: { check: BoardCheck; issue: BoardIssue; column: string; board: Board }) {
  return (
    <span className={`board-flag${isSevere(check) ? " board-flag--severe" : " board-flag--warn"}`} title={checkSentence(check, issue, column, board)}>
      {checkLabel(check)}
    </span>
  );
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
  return [issue.id, issue.title, issue.summary ?? "", issue.file].some((s) => s.toLowerCase().includes(text));
}

function allIssues(board: Board): BoardIssue[] {
  return board.columns.flatMap((c) => c.issues);
}

function relatedLabels(board: Board): string[] {
  return [...new Set(allIssues(board).flatMap((i) => i.related.map((r) => r.label)))].sort((a, b) => a.localeCompare(b));
}

// The board

function IssueCard({ issue, column, board, project, selected }: { issue: BoardIssue; column: BoardColumn; board: Board; project: string; selected: boolean }) {
  const tone = toneOf(column.name);
  return (
    <a
      className={`issue-card issue-card--${tone}${selected ? " is-selected" : ""}${issue.checks.length > 0 ? " has-checks" : ""}`}
      href={hrefFor({ screen: "boards", project, board: board.path, issue: issue.id })}
      aria-current={selected ? "true" : undefined}
      data-testid={`issue-${issue.id}`}
    >
      <span className="issue-card__top">
        <span className="issue-id">{issue.id}</span>
        <span className="issue-card__flags">
          {issue.archived && <span className="board-flag">archived</span>}
          {issue.checks.map((c) => (
            <CheckBadge key={c.kind} check={c} issue={issue} column={column.name} board={board} />
          ))}
        </span>
      </span>
      <span className="issue-card__title">{issue.title}</span>
      {issue.summary !== null && <span className="issue-card__summary">{issue.summary}</span>}
      {(issue.related.length > 0 || issue.opened !== null) && (
        <span className="issue-card__foot">
          {issue.related.map((r) => (
            <span key={r.href} className="issue-card__related">
              {r.label}
            </span>
          ))}
          {issue.opened !== null && <span className="issue-card__opened">opened {issue.opened}</span>}
        </span>
      )}
    </a>
  );
}

function Lane({ column, board, project, filter, selected }: { column: BoardColumn; board: Board; project: string; filter: Filter; selected: string | null }) {
  const shown = column.issues.filter((i) => matches(i, filter));
  const archivedHidden = filter.archived ? 0 : column.issues.filter((i) => i.archived).length;
  const tone = toneOf(column.name);
  return (
    <section className={`board-lane board-lane--${tone}`} aria-label={`${column.name}, ${shown.length} ${shown.length === 1 ? "issue" : "issues"}`}>
      <header className="board-lane__head" title={column.description}>
        <span className="board-lane__name">{column.name}</span>
        <span className="board-lane__count">{shown.length}</span>
        {!column.declared && <span className="board-flag board-flag--warn">undeclared</span>}
      </header>
      {column.description !== "" && <p className="board-lane__description">{column.description}</p>}
      <ol className="board-lane__body">
        {shown.map((i) => (
          <li key={`${i.id}:${i.file}`}>
            <IssueCard issue={i} column={column} board={board} project={project} selected={selected === i.id} />
          </li>
        ))}
        {shown.length === 0 && <li className="board-lane__empty">No issues.</li>}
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
            <dd>{c.description === "" ? <span className="muted">Not declared in columns.</span> : c.description}</dd>
          </div>
        ))}
      </dl>
      <h3 className="panel-heading">Checks</h3>
      <p className="small">
        {checked === 0
          ? "Every issue's card agrees with the board."
          : `${checked} ${checked === 1 ? "issue disagrees" : "issues disagree"} with ${board.path}, or ${checked === 1 ? "has" : "have"} no card.`}
      </p>
      <h3 className="panel-heading">Source</h3>
      <p className="small">
        Read from <code>{board.path}</code> and the cards it lists, as they are on disk. Order in a column is priority, highest first.
        {board.last_id !== null && <> The last id given is {board.last_id}.</>}
      </p>
    </div>
  );
}

function IssuePanel({ project, board, issue, column }: { project: string; board: Board; issue: BoardIssue; column: string }) {
  const card = useAsync((c) => (issue.card === null ? Promise.resolve(null) : c.card(project, issue.card)), [project, issue.card]);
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
          <span className={`issue-panel__column issue-panel__column--${toneOf(column)}`}>{column}</span>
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
          <code>{issue.card ?? issue.file}</code>
        </dd>
        {issue.related.length > 0 && (
          <>
            <dt>Related</dt>
            <dd>
              <ul className="issue-panel__related">
                {issue.related.map((r) => (
                  <li key={r.href}>
                    {r.card === null ? <span title={r.href}>{r.label}</span> : <a href={hrefFor({ screen: "knowledge", project, path: r.card })}>{r.label}</a>}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
      {issue.checks.length > 0 && (
        <div className="issue-panel__checks" role="note">
          <h3 className="panel-heading">Checks</h3>
          <ul>
            {issue.checks.map((c) => (
              <li key={c.kind}>{checkSentence(c, issue, column, board)}</li>
            ))}
          </ul>
        </div>
      )}
      {issue.card !== null && (
        <p className="small">
          <a href={hrefFor({ screen: "knowledge", project, path: issue.card })}>Open the card in Knowledge</a> to change it.
        </p>
      )}
      <div className="issue-panel__card">
        {card.state === "loading" && <Loading />}
        {card.state === "error" && <Failed error={card.error} />}
        {card.state === "ok" && card.value !== null && (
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

function find(board: Board, id: string | null): { issue: BoardIssue; column: string } | null {
  if (id === null) return null;
  for (const column of board.columns) {
    const issue = column.issues.find((i) => i.id === id);
    if (issue !== undefined) return { issue, column: column.name };
  }
  return null;
}

/** Boards: every kanban.yaml of the project, one at a time, with the selected issue beside it. */
export function Boards({ project, board: boardPath, issue: issueId }: { project: string; board: string | null; issue: string | null }) {
  const boards = useAsync((c) => c.boards(project), [project]);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);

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

  if (current === null) {
    return (
      <Workspace title="Board">
        <div className="screen boards">
          <header className="screen__head">
            <h1>Boards</h1>
            <p className="muted" role="note">
              This project has no board: its vault holds no <code>kanban.yaml</code>. The Kanban convention keeps one at{" "}
              <code>issues/kanban.yaml</code>, with one card per issue beside it.
            </p>
          </header>
        </div>
      </Workspace>
    );
  }

  const all = boards.value;
  const issues = allIssues(current);
  const panel =
    selected === null ? (
      <BoardPanel board={current} />
    ) : (
      <IssuePanel key={selected.issue.id} project={project} board={current} issue={selected.issue} column={selected.column} />
    );

  return (
    <Workspace title={selected === null ? "Board" : `Issue ${selected.issue.id}`} panel={panel}>
      <div className="screen boards">
        <header className="screen__head">
          <h1>{current.title}</h1>
          <p className="muted">
            {current.description !== "" && <>{current.description} </>}
            <code className="boards__path">{current.path}</code> · {issues.length} {issues.length === 1 ? "issue" : "issues"}
          </p>
        </header>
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
                <Lane key={c.name} column={c} board={current} project={project} filter={filter} selected={selected?.issue.id ?? null} />
              ))}
            </div>
          </>
        )}
      </div>
    </Workspace>
  );
}
