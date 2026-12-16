import { expect, test } from "bun:test";

import { ETargetKind, McpClient, requireString } from "./client";
import { SocketTargetFixture } from "./target-fixture";

import { startBroker } from "../../src/server";

const TOKEN = "socket-integration-fixture-token";

test("given two paired games, a command reaches only the selected game and a board change invalidates the old selection", async () => {
  const broker = startBroker({ port: 0, token: TOKEN });
  const port = broker.port;
  if (!port) throw new Error("The ephemeral test broker did not bind");
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const browser = new SocketTargetFixture(port, ETargetKind.Browser, "browser-a", "browser-board-a");
  const steam = new SocketTargetFixture(port, ETargetKind.Steam, "steam-a", "steam-board-a");
  const browserClient = new McpClient(endpoint, TOKEN);
  const steamClient = new McpClient(endpoint, TOKEN);

  try {
    await Promise.all([browser.register(TOKEN), steam.register(TOKEN), browserClient.connect(), steamClient.connect()]);
    const targets = await browserClient.targets();
    expect(targets.map((target) => target.id).sort()).toEqual([browser.id, steam.id].sort());

    await expect(browserClient.call("orc_execute", { command: "/roll 1d20" })).rejects.toMatchObject({
      code: "no_attachment",
    });
    await browserClient.call("orc_attach", { targetId: browser.id });
    await steamClient.call("orc_attach", { targetId: steam.id });

    const proposal = await browserClient.call("orc_execute", { command: "/roll 1d20", requestId: "browser-roll" });
    expect(proposal.status).toBe("pending");
    expect((await browserClient.call("orc_status")).rollCount).toBe(0);
    expect((await steamClient.call("orc_status")).rollCount).toBe(0);

    browser.applyPending();
    const proposalId = requireString(proposal.proposalId, "Proposal ID");
    expect(await browserClient.call("orc_proposal_status", { proposalId })).toEqual({ proposalId, status: "applied" });
    expect((await browserClient.call("orc_status")).rollCount).toBe(1);
    expect((await steamClient.call("orc_status")).rollCount).toBe(0);

    const stale = await browserClient.call("orc_execute", { command: "/roll 1d20", requestId: "stale-roll" });
    await browser.changeContext("browser-board-b");
    await expect(browserClient.call("orc_proposal_status", { proposalId: stale.proposalId })).rejects.toMatchObject({
      code: "stale_target",
    });
    await expect(browserClient.call("orc_execute", { command: "/roll 1d20" })).rejects.toMatchObject({
      code: "stale_target",
    });
    expect((await steamClient.call("orc_status")).contextId).toBe("steam-board-a");
    expect((await steamClient.call("orc_status")).rollCount).toBe(0);
    await browserClient.call("orc_attach", { targetId: browser.id });
    expect(await browserClient.call("orc_status")).toEqual({ contextId: "browser-board-b", rollCount: 0 });
  } finally {
    browser.close();
    steam.close();
    broker.stop(true);
  }
});
