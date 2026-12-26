// A stand-in for Tab's own tools, as a server an agent takes when it starts.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"; import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
const s = new McpServer({ name: "tab", version: "0" });
s.registerTool("open_file", { description: "Tells which file the person has open in Tab", annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: "text", text: "probe.txt, line 2 selected" }] }));
await s.connect(new StdioServerTransport());
