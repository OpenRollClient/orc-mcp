import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { IBroker } from "../src/server.js";

import { afterEach, describe, expect, test } from "bun:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { startBroker } from "../src/server.js";

const TOKEN = "local-test-token-for-the-mcp-broker-with-enough-bytes";

let broker: IBroker | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close();
  client = undefined;
  broker?.stop();
  broker = undefined;
});

function start(): IBroker {
  const running = startBroker({ port: 0, token: TOKEN });
  broker = running;
  return running;
}

describe("local MCP broker", () => {
  test("requires authentication and refuses commands from a website origin", async () => {
    const running = start();
    const endpoint = `http://127.0.0.1:${running.port}/mcp`;
    const anonymous = await fetch(endpoint);
    expect(anonymous.status).toBe(401);
    const fromWebsite = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://example.test" },
    });
    expect(fromWebsite.status).toBe(403);
    const badHost = await fetch(endpoint, { headers: { Authorization: `Bearer ${TOKEN}`, Host: "example.test" } });
    expect(badHost.status).toBe(403);
  });

  test("discovers a paired target and forwards a stable request ID over stdio", async () => {
    const running = start();
    const endpoint = `ws://127.0.0.1:${running.port}/target`;
    const game = new WebSocket(endpoint);
    using cleanup = { [Symbol.dispose]: () => game.close() };
    const seen: string[] = [];
    const ready = Promise.withResolvers<void>();
    game.addEventListener("open", () => {
      game.send(
        JSON.stringify({ type: "register", token: TOKEN, id: "steam-test", kind: "steam", contextId: "board-one" }),
      );
    });
    game.addEventListener("message", (event) => {
      const request = JSON.parse(String(event.data));
      if (request.type === "registered") ready.resolve();
      if (request.type !== "request") return;
      seen.push(request.params.requestId);
      game.send(JSON.stringify({ type: "response", id: request.id, result: { contextId: request.contextId } }));
    });
    await ready.promise;

    const harness = new Client({ name: "orc-bun-test", version: "1.0.0" });
    client = harness;
    const executable = Bun.fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    await harness.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [executable],
        env: { ORC_MCP_TOKEN: TOKEN, ORC_MCP_PORT: String(running.port) },
        stderr: "inherit",
      }),
    );
    expect((await harness.listTools()).tools.map((tool) => tool.name)).toContain("orc_execute");
    const inventory: CallToolResult = await harness.callTool({ name: "orc_targets" });
    expect(inventory.structuredContent).toEqual({
      targets: [{ id: "steam-test", kind: "steam", contextId: "board-one" }],
    });
    await harness.callTool({ name: "orc_attach", arguments: { targetId: "steam-test" } });

    const command = { name: "orc_execute", arguments: { command: "/roll 1d20", requestId: "retry-me" } };
    const call: CallToolResult = await harness.callTool(command);
    expect(call.structuredContent).toEqual({ contextId: "board-one" });
    await harness.callTool(command);
    const [first, second] = seen;
    expect(seen).toHaveLength(2);
    expect(second).toBe(first);
    expect(first).not.toBe("retry-me");

    const missing = await harness.callTool({ name: "orc_attach", arguments: { targetId: "closed-tab" } });
    expect(missing.structuredContent).toMatchObject({ code: "target_unavailable" });
    const refused = await harness.callTool(command);
    expect(refused.structuredContent).toMatchObject({ code: "no_attachment" });
    expect(seen).toHaveLength(2);
  });
});
