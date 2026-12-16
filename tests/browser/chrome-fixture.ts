import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "chrome-test-target", version: "1.0.0" }, { capabilities: { tools: {} } });
const pages = [
  { id: 1, url: "https://example.org/private" },
  { id: 2, url: "https://openrollclient.com.example.org/" },
];
const count = Number(Bun.argv[2] ?? "0");
for (let item = 0; item < count; item++)
  pages.push({ id: item + 3, url: "https://openrollclient.com/game?private-metadata" });

server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
  const args = params.arguments ?? {};
  if (params.name === "select_page") {
    if (
      args.bringToFront !== true ||
      !pages.some((page) => page.id === args.pageId && page.url.startsWith("https://openrollclient.com/"))
    ) {
      throw new Error("wrong page");
    }
  } else if (params.name === "new_page") {
    if (args.url !== "https://openrollclient.com") throw new Error("wrong origin");
    pages.push({ id: 7, url: args.url });
  } else if (params.name !== "list_pages") {
    throw new Error("unexpected browser command");
  }
  return { content: [], structuredContent: { pages } };
});

await server.connect(new StdioServerTransport());
