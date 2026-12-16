import { expect, test } from "bun:test";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { startBroker } from "../../src/server";
import { ETargetKind } from "./client";
import { SocketTargetFixture } from "./target-fixture";
import { resolve } from "node:path";

for (const stdio of [false, true])
  for (const modern of [true, false]) {
    test(`${stdio ? "stdio" : "HTTP"} ${modern ? "2026-07-28" : "legacy"} routes only to the chosen game and rejects stale selections`, async () => {
      const token = crypto.randomUUID();
      const broker = startBroker({ port: 0, token });
      const game = new SocketTargetFixture(
        broker.port,
        ETargetKind.Browser,
        "game-one",
        "board-one",
      );
      const other = new SocketTargetFixture(
        broker.port,
        ETargetKind.Steam,
        "game-two",
        "board-two",
      );
      const client = new Client(
        { name: "test", version: "1" },
        {
          versionNegotiation: {
            mode: modern ? { pin: "2026-07-28" } : "legacy",
          },
        },
      );
      try {
        await Promise.all([game.register(token), other.register(token)]);
        const transport = stdio
          ? new StdioClientTransport({
              command: process.execPath,
              args: [resolve(import.meta.dir, "../../src/cli.ts")],
              env: { ORC_MCP_PORT: String(broker.port), ORC_MCP_TOKEN: token },
            })
          : new StreamableHTTPClientTransport(
              new URL(`http://127.0.0.1:${broker.port}/mcp`),
              {
                requestInit: { headers: { Authorization: "Bearer " + token } },
              },
            );
        await client.connect(transport);
        expect(client.getProtocolEra()).toBe(modern ? "modern" : "legacy");
        const tools = await client.listTools();
        expect(
          tools.tools
            .find((t) => t.name === "orc_status")
            ?.inputSchema.required?.includes("attachment") ?? false,
        ).toBe(modern);
        const call = (name: string, args: Record<string, string>) =>
          client.callTool({ name, arguments: args });
        const result = await call("orc_attach", { targetId: game.id });
        const attachment = result.structuredContent?.attachment;
        const args: Record<string, string> = {};
        if (modern) {
          if (typeof attachment !== "string")
            throw Error("expected an attachment");
          args.targetId = game.id;
          args.attachment = attachment;
          expect((await call("orc_status", {})).isError).toBe(true);
          expect(
            (await call("orc_status", { ...args, targetId: other.id })).isError,
          ).toBe(true);
        }
        expect(
          (await call("orc_status", args)).structuredContent?.contextId,
        ).toBe("board-one");
        await game.changeContext("changed");
        expect((await call("orc_status", args)).isError).toBe(true);
      } finally {
        await client.close();
        game.close();
        other.close();
        broker.stop(true);
      }
    }, 12000);
  }
