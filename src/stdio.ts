import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  Server,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport,
} from "@modelcontextprotocol/server/stdio";
import { SERVER_ID, SERVER_OPTIONS } from "./tools.js";

const MODERN = "2026-07-28";

export async function startStdioProxy(
  port: number,
  token: string,
): Promise<void> {
  serveStdio(
    ({ era }) => {
      const server = new Server(SERVER_ID, {
        ...SERVER_OPTIONS,
        supportedProtocolVersions: [MODERN, ...SUPPORTED_PROTOCOL_VERSIONS],
        instructions:
          SERVER_OPTIONS.instructions +
          " For modern calls include targetId and attachment returned by orc_attach.",
      });
      let connection: Promise<Client> | undefined;
      let active: StreamableHTTPClientTransport | undefined;
      async function connect(modern: boolean) {
        const client = new Client(SERVER_ID, {
          versionNegotiation: { mode: modern ? { pin: MODERN } : "legacy" },
        });
        const transport = new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/mcp`),
          {
            requestInit: {
              headers: { Authorization: `Bearer ${token}` },
              redirect: "error",
            },
          },
        );
        try {
          await client.connect(transport, { timeout: 5000 });
          active = transport;
          return client;
        } catch (error) {
          await client.close();
          connection = undefined;
          throw error;
        }
      }
      function broker() {
        return (connection ??= connect(era === "modern"));
      }
      server.setRequestHandler("tools/list", async ({ params }, ctx) =>
        (await broker()).listTools(params, { signal: ctx.mcpReq.signal }),
      );
      server.setRequestHandler("tools/call", async ({ params }, ctx) =>
        (await broker()).callTool(params, { signal: ctx.mcpReq.signal }),
      );

      server.onclose = () => {
        void connection
          ?.then(async (client) => {
            if (active?.sessionId)
              await active.terminateSession().catch(() => undefined);
            await client.close();
          })
          .catch(() => undefined);
      };
      return server;
    },
    {
      transport: new StdioServerTransport(process.stdin, process.stdout, {
        maxBufferSize: 65536,
      }),
    },
  );
}
