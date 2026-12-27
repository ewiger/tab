import type { Cell } from "@hypermarkdown/core";
import type { TabClient } from "../api/client";
import { ApiError, errorMessage } from "../api/errors";
import type { Card, RunAnswer } from "../api/types";

/** Whether hql found the cells this page found. An output written by another count would land in the wrong place. */
function agree(cells: readonly Cell[], answer: RunAnswer): boolean {
  return cells.length === answer.cells.length && cells.every((c, i) => answer.cells[i]?.hash === c.hash && answer.cells[i]?.id === c.id);
}

/** What the failed cell says, or else the first of the cells before it that failed. */
function reason(answer: RunAnswer, index: number): string {
  const failed = [answer.cells[index], ...answer.cells].find((c) => c?.status === "error");
  return failed?.diagnostics?.map((d) => d.message).find((m) => m !== undefined) ?? failed?.markdown ?? "The cell did not run.";
}

/**
 * Runs one cell of a card, with the cells it reads, and saves its output in
 * the card. Answers what went wrong, and then the card is as it was.
 */
export async function runCell(client: TabClient, core: typeof import("./core"), project: string, card: Card, index: number): Promise<string | null> {
  const { cells } = core.scanCells(card.source);
  const cell = cells[index];
  if (cell === undefined) return "That cell is no longer in the card.";
  try {
    const answer = await client.runCells(project, { path: card.path, source: core.maskForHql(card.source), ...(cell.id === null ? {} : { cell: cell.id }) });
    if (!agree(cells, answer)) return "hql reads this card's cells differently from Tab, so nothing was written.";
    const result = answer.cells[index];
    if (result === undefined || result.status !== "ok") return reason(answer, index);
    const edit = core.outputEdit(card.source, cell, { status: "ok", hash: result.hash, markdown: result.markdown });
    const source = card.source.slice(0, edit.start) + edit.text + card.source.slice(edit.end);
    await client.saveCard(project, card.path, source, core.sha256(card.source));
    return null;
  } catch (e) {
    if (e instanceof ApiError && e.reason === "changed") return "The card changed while the cell ran, so its output was not saved. Run it again.";
    return errorMessage(e);
  }
}
