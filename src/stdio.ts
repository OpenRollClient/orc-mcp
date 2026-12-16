import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { SERVER_ID, SERVER_OPTIONS } from "./tools.js";

export async function startStdioProxy(port: number, token: string): Promise<void> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: "error" },
  });
  const adapter: Transport = {
    start: () => transport.start(),
    send: (message, options) => transport.send(message, options),
    close: () => transport.close(),
    setProtocolVersion: (version) => transport.setProtocolVersion(version),
  };
  transport.onmessage = (message) => adapter.onmessage?.(message);
  transport.onerror = (error) => adapter.onerror?.(error);
  transport.onclose = () => adapter.onclose?.();
  const broker = new Client(SERVER_ID);
  await broker.connect(adapter, { timeout: 5_000 });

  const server = new Server(SERVER_ID, SERVER_OPTIONS);
  server.setRequestHandler(ListToolsRequestSchema, ({ params }, { signal }) => broker.listTools(params, { signal }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }, { signal }) =>
    broker.callTool(params, CallToolResultSchema, { signal }),
  );

  const onEnd = () => {
    void server.close();
  };
  server.onclose = () => {
    process.stdin.off("end", onEnd);
    void transport
      .terminateSession()
      .catch(() => undefined)
      .finally(() => {
        void broker.close();
      });
  };
  process.stdin.once("end", onEnd);
  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 65_536 }));
}
