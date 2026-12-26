import { linesDiffComputers } from "@codingame/monaco-vscode-api/vscode/vs/editor/common/diff/linesDiffComputers";
import type * as vscodeApi from "vscode";

/** An agent's proposal in the workbench's own diff editor, with Accept and Reject above each change. The file gets the result. */
export async function reviewInWorkbench(vscode: typeof vscodeApi, file: vscodeApi.Uri, base: string, proposed: string): Promise<void> {
  const sides = { base: base.split("\n"), proposed: proposed.split("\n") }, changed = new vscode.EventEmitter<vscodeApi.Uri>(), lenses = new vscode.EventEmitter<void>();
  const uri = (side: string) => file.with({ scheme: "proposal", query: side }), off: vscodeApi.Disposable[] = [changed, lenses];
  const changes = () => linesDiffComputers.getDefault().computeDiff(sides.base, sides.proposed, { ignoreTrimWhitespace: false, maxComputationTimeMs: 1000, computeMoves: false }).changes;
  off.push(vscode.workspace.registerTextDocumentContentProvider("proposal", { onDidChange: changed.event, provideTextDocumentContent: (u) => (u.query === "base" ? sides.base : sides.proposed).join("\n") }));
  const command = `tab.review.${Date.now()}`;
  off.push(vscode.commands.registerCommand(command, async (index: number, accept: boolean) => {
    const c = changes()[index]; if (!c) return;
    const [from, to, a, b] = accept ? [sides.proposed, sides.base, c.modified, c.original] : [sides.base, sides.proposed, c.original, c.modified];
    to.splice(b.startLineNumber - 1, b.length, ...from.slice(a.startLineNumber - 1, a.endLineNumberExclusive - 1));
    changed.fire(uri("base")); changed.fire(uri("proposed")); lenses.fire();
    if (changes().length) return;
    const doc = await vscode.workspace.openTextDocument(file), edit = new vscode.WorkspaceEdit();
    edit.replace(file, new vscode.Range(0, 0, doc.lineCount, 0), sides.base.join("\n")); await vscode.workspace.applyEdit(edit);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor"); await vscode.window.showTextDocument(doc); off.forEach((d) => d.dispose());
  }));
  off.push(vscode.languages.registerCodeLensProvider({ scheme: "proposal" }, { onDidChangeCodeLenses: lenses.event, provideCodeLenses: (doc) => doc.uri.query === "base" ? [] : changes().flatMap((c, i) => {
    const line = Math.min(c.modified.startLineNumber - 1, doc.lineCount - 1), at = new vscode.Range(line, 0, line, 0);
    return [new vscode.CodeLens(at, { title: "Accept", command, arguments: [i, true] }), new vscode.CodeLens(at, { title: "Reject", command, arguments: [i, false] })];
  }) }));
  await vscode.commands.executeCommand("vscode.diff", uri("base"), uri("proposed"), "Proposed change", { preview: true });
}
