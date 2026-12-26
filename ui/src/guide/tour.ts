// The tour of a project, made of what the project really holds when it starts.
// In the full design the orchestrator writes the steps; here Tab puts them
// together from the API's answers, and nothing in them is invented.

import type { TabClient } from "../api/client";
import type { BoardColumn, BoardIssue } from "../api/types";
import { displayName, hhmm, preview } from "../lib/format";
import { hrefFor, type Route } from "../lib/router";
import { readIndex, targetsOf } from "./targets";

/** One sentence and, when it needs one, one screen. */
export interface Step {
  say: string;
  /** The screen that opens as the sentence begins; null to stay. */
  route: Route | null;
  /** What to point out on it: a CSS selector. */
  point: string | null;
}

const COUNT = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function count(n: number, one: string, many = `${one}s`): string {
  return `${COUNT[n] ?? String(n)} ${n === 1 ? one : many}`;
}

function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function join(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The first sentence, without Markdown, cut between words when it is long. */
function clean(text: string, max: number): string {
  const [first = ""] = preview(text, 1000).split(/(?<=[.?!])\s/);
  const whole = first.replace(/[.,;:]$/, "");
  return whole.length <= max ? whole : `${whole.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

/** A title without the explanation after its dash. */
function short(title: string): string {
  return clean(title.split(" — ")[0] ?? title, 90);
}

export async function buildTour(client: TabClient, project: string): Promise<Step[]> {
  const [index, inbox] = await Promise.all([
    readIndex(client, project),
    // Without a name set there is no inbox to read; the tour goes without it.
    client.projectInbox(project).catch(() => null),
  ]);
  const steps: Step[] = [];
  const targets = targetsOf(project, index);

  const board = index.boards[0];
  if (board === undefined) {
    steps.push({ say: `This is ${project}, and it has no board yet.`, route: { screen: "boards", project, board: null, issue: null }, point: null });
  } else {
    const open = (c: BoardColumn) => c.issues.filter((i) => !i.archived);
    const lane = (name: string) => board.columns.find((c) => c.name.toLowerCase() === name);
    const filled = board.columns.filter((c) => c.name.toLowerCase() !== "done" && open(c).length > 0);
    steps.push({
      say: `This is ${project}, and its board has ${filled.length === 0 ? "no open issues" : join(filled.map((c) => `${COUNT[open(c).length] ?? open(c).length} in ${c.name}`))}.`,
      route: { screen: "boards", project, board: board.path, issue: null },
      point: ".board-lanes",
    });
    const show = (issue: BoardIssue, before: string) =>
      steps.push({
        say: `${before} issue ${issue.id}, “${short(issue.title)}”.`,
        route: { screen: "boards", project, board: board.path, issue: issue.id },
        point: `[data-testid="issue-${issue.id}"]`,
      });
    const doing = lane("doing");
    const todo = lane("todo");
    const now = doing === undefined ? undefined : open(doing)[0];
    const next = todo === undefined ? undefined : open(todo);
    if (now !== undefined) show(now, "Being worked on is");
    // The newest, which is what the person is most likely to be thinking about.
    const planned = next?.reduce<BoardIssue | undefined>((m, i) => (m === undefined || (i.opened ?? "") > (m.opened ?? "") ? i : m), undefined);
    if (planned !== undefined) {
      show(planned, "The newest of what comes next is");
      const card = planned.related.find((r) => r.card !== null && r.card.startsWith("proposals/"))?.card;
      const proposal = targets.find((t) => t.kind === "proposal" && t.path === card);
      if (proposal !== undefined) {
        steps.push({ say: `Its design is written down in ${proposal.label}, “${short(proposal.title)}”.`, route: proposal.route, point: ".card-view__head" });
      }
    }
  }

  const session = index.sessions[0];
  if (session !== undefined) {
    const at = (tab: "conversation" | "summary", entry: string | null): Route => ({ screen: "session", project, id: session.id, entry, tab });
    const agents = session.participants.filter((p) => p.kind === "agent").length;
    steps.push({
      say: `The newest session is “${short(session.title ?? session.id)}”, with ${count(agents, "agent")} and ${count(session.events, "entry", "entries")}.`,
      route: at("conversation", null),
      point: ".session__title",
    });
    const [detail, events] = await Promise.all([client.discussion(project, session.id), client.events(project, session.id)]);
    const last = events[events.length - 1];
    if (last !== undefined) {
      steps.push({
        say: `The last to write there was ${displayName(last.author)}, at ${hhmm(last.at)}, about “${clean(last.subject, 80)}”.`,
        route: at("conversation", last.id),
        point: `[id="entry-${last.id}"] header`,
      });
    }
    const first = detail.waiting_on[0];
    if (first !== undefined) {
      const n = detail.waiting_on.length;
      steps.push({
        say: `Its summary lists ${count(n, "thing")} that ${n === 1 ? "waits" : "wait"} on a person${n === 1 ? "" : ", the first being"}: “${clean(first.replace(/^\*\*[^*]+\*\*:?\s*/, ""), 110)}”.`,
        route: at("summary", null),
        point: ".document",
      });
    }
  }

  if (inbox !== null) {
    steps.push({
      say: inbox.length === 0 ? "Your inbox is empty, so no agent waits for an answer from you." : `${sentenceCase(count(inbox.length, "entry", "entries"))} in your inbox ${inbox.length === 1 ? "waits" : "wait"} for your answer.`,
      route: { screen: "inbox", project },
      point: '.project-menu a[href$="/inbox"]',
    });
  }
  steps.push({
    say: "And this is one way for the editor, the chat and the board to share a screen, with stand-ins for the editor and the chat.",
    route: { screen: "layouts", project, layout: "stage", issue: null },
    point: ".layout-picker",
  });
  steps.push({ say: "That was the tour, and “take me back” returns you to where you started.", route: null, point: null });
  return steps;
}

export function stepHash(step: Step): string | null {
  return step.route === null ? null : hrefFor(step.route);
}
