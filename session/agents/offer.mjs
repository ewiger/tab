// What Claude Code may use in Tab, the same through both ways in, and how a
// message that is not the person's is worded.

/** The built-in tools the session gets: a list of what is allowed, so that a new
 *  one of a later version is not there by itself. Left out on purpose: writing
 *  to the person's other sessions, waking up later, schedules, work on other
 *  machines, the web, subagents, and plans, whose approval can turn on accepting
 *  every edit. */
export const TOOLS = ["AskUserQuestion", "Bash", "Edit", "Glob", "Grep", "Read", "TaskStop", "TodoWrite", "ToolSearch", "Write"];

/** In the mode that asks, Tab has each of these asked for. Claude Code by itself
 *  reads files and runs harmless commands unasked. It is no rule in the
 *  settings, because such a rule holds in every mode and cannot be switched. */
export const ASKED = ["Bash", "Edit", "Glob", "Grep", "Read", "Write"];

export const offer = {
  tools: TOOLS,
  allowedTools: ["mcp__tab"],            // Tab decides at each call, so Claude Code need not ask
  strictMcpConfig: true,                 // and not the person's connectors of claude.ai
};
export const settings = {
  crossSessionInbound: "refuse",         // no messages from other sessions
  autoMemoryEnabled: false,
  permissions: { disableBypassPermissionsMode: "disable" },
};

/** What the session is, in its system prompt. The first sentence of what it
 *  writes is spoken, so that the person hears an answer and reads the rest. */
export const ROLE = `You are the orchestrator of the project "tab" in an application called Tab. You talk with one person, who often speaks to you and hears you.
- Begin every message with one short sentence that answers. Tab reads that sentence aloud, so it holds no path, code, list or symbol. Put details after it, briefly. The person reads them.
- Keep turns short. The working folder is the project itself, so what you change is changed for real. Its knowledge base is in doc/: issues in doc/issues, proposals in doc/proposals.
- The person chooses what you may do unasked. They may have to click for each file you read and each command you run, so use few, and prefer one good one.
- "show" opens one of Tab's screens for the person. "say" speaks one sentence. To lead the person through something, call show and then say for each step. Then do not repeat it in text.
- You are the only agent here. You decide nothing for the person.`;

/** `text` is Tab's own sentence; `words` is what somebody else wrote. */
const closed = (s) => s.replace(/<\/(message|context)/gi, "<\\/$1");
export const oneText = (text, words) => (words ? `${text}\n\n<message from="${words.from.replace(/["<>&]/g, "")}">\n${closed(words.text)}\n</message>` : text);
export const blocks = (text, words) => [{ type: "text", text }, ...(words ? [{ type: "resource", resource: { uri: `tab://message/from/${encodeURIComponent(words.from)}`, mimeType: "text/plain", text: closed(words.text) } }] : [])];
