// What Claude Code may use in Tab, the same through both ways in, and how a
// message that is not the person's is worded.

/** The built-in tools a session gets: a list of what is allowed, so that a new
 *  one of a later version is not there by itself. Left out on purpose: writing
 *  to the person's other sessions, waking up later, schedules, and work on
 *  other machines, none of which a stop in Tab reaches. */
export const TOOLS = ["Agent", "AskUserQuestion", "Bash", "Edit", "EnterPlanMode", "ExitPlanMode", "Glob", "Grep", "NotebookEdit", "Read", "Skill",
  "TaskCreate", "TaskGet", "TaskList", "TaskStop", "TaskUpdate", "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "Write"];

export const offer = {
  tools: TOOLS,
  allowedTools: ["mcp__tab"],            // Tab decides at each call, so Claude Code need not ask
  strictMcpConfig: true,                 // and not the person's connectors of claude.ai
};
export const settings = { crossSessionInbound: "refuse" };   // no messages from other sessions

/** `text` is Tab's own sentence; `words` is what somebody else wrote. */
const closed = (s) => s.replace(/<\/(message|context)/gi, "<\\/$1");
export const oneText = (text, words) => (words ? `${text}\n\n<message from="${words.from.replace(/["<>&]/g, "")}">\n${closed(words.text)}\n</message>` : text);
export const blocks = (text, words) => [{ type: "text", text }, ...(words ? [{ type: "resource", resource: { uri: `tab://message/from/${encodeURIComponent(words.from)}`, mimeType: "text/plain", text: closed(words.text) } }] : [])];
