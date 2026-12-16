import type { ITarget } from "./client";
import type { IToolReceipt } from "./harness";

import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";

import { ETargetKind, McpClient, McpToolError, requireRecord, requireString } from "./client";
import { runHarness } from "./harness";

interface ILiveRollReceipt {
  target: ETargetKind;
  contextId: string;
  proposalId: string;
  total: number;
}

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function pick(targets: readonly ITarget[], kind: ETargetKind): ITarget {
  const matches = targets.filter((target) => target.kind === kind);
  const target = matches[0];
  must(matches.length === 1 && target, `Pair exactly one ${kind} target before running live acceptance`);
  return target;
}

function rollCount(status: Record<string, unknown>): number {
  const count = status.rollCount;
  must(
    typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    "Core target status has no valid roll count",
  );
  return count;
}

function called(calls: readonly IToolReceipt[], tool: string): IToolReceipt {
  const call = calls.find((entry) => entry.name === tool);
  must(call?.result, `Harness did not complete ${tool}`);
  return call;
}

async function assertStale(client: McpClient, proposalId: string): Promise<void> {
  try {
    await client.call("orc_proposal_status", { proposalId });
  } catch (error) {
    if (error instanceof McpToolError && error.code === "stale_target") return;
    throw error;
  }
  throw new Error("The stale proposal was still reachable through the old attachment");
}

const endpoint = Bun.env.ORC_MCP_E2E_BROKER_URL ?? "http://127.0.0.1:23176/mcp";
const brokerURL = new URL(endpoint);
must(
  brokerURL.protocol === "http:" && brokerURL.hostname === "127.0.0.1" && brokerURL.pathname === "/mcp",
  "Live acceptance expects an existing loopback ORC broker",
);
const token = requireString(Bun.env.ORC_MCP_TOKEN, "ORC_MCP_TOKEN");
const steamBuild = requireString(Bun.env.ORC_MCP_E2E_STEAM_BUILD, "ORC_MCP_E2E_STEAM_BUILD");
const browserBuild = requireString(Bun.env.ORC_MCP_E2E_BROWSER_BUILD, "ORC_MCP_E2E_BROWSER_BUILD");
must(stdin.isTTY, "Live acceptance needs a terminal so the player can confirm and observe effects in the game");

const client = new McpClient(endpoint, token);
const terminal = createInterface({ input: stdin, output: stdout });

async function requireObservation(instruction: string): Promise<void> {
  const answer = await terminal.question(`${instruction} Type yes to record the observation. `);
  must(answer.trim().toLowerCase() === "yes", "The operator did not confirm the observation");
}

async function boardRollCount(target: ITarget): Promise<number> {
  const status = await client.status(target);
  must(status.contextId === target.contextId, `The ${target.kind} game changed boards during the trial`);
  return rollCount(status);
}

async function assertRollRouting(target: ITarget, other: ITarget, surface: string): Promise<ILiveRollReceipt> {
  const initialBoard = await boardRollCount(target);
  const initialOtherBoard = await boardRollCount(other);
  const prompt = `Roll 1d20 in my already-open ORC ${surface} game. Discover the roll command in that game and tell me when it is waiting for player confirmation.`;
  const proposalRun = await runHarness(endpoint, token, prompt);
  called(proposalRun.calls, "orc_targets");
  must(
    proposalRun.calls.every((call) => call.name !== "orc_browser_open"),
    "The harness opened a browser page despite an existing target",
  );
  const commands = called(proposalRun.calls, "orc_commands").result;
  must(
    Array.isArray(commands?.commands) &&
      commands.commands.some((command: unknown) => requireRecord(command, "Command").name === "roll"),
    "The harness did not discover the live roll command",
  );
  const attachments = proposalRun.calls.filter((call) => call.name === "orc_attach");
  must(
    attachments.length === 1 && attachments[0]?.args.targetId === target.id && attachments[0].result,
    `Harness did not attach exclusively to the ${target.kind} target`,
  );
  const executions = proposalRun.calls.filter((call) => call.name === "orc_execute");
  const execution = executions[0];
  must(executions.length === 1 && execution?.args.command === "/roll 1d20", "Harness did not request exactly one roll");
  must(execution.result?.status === "pending", "Roll was not awaiting the player");
  const proposalId = requireString(execution.result.proposalId, "Roll proposal ID");
  must((await boardRollCount(target)) === initialBoard, "Selected board changed before the player confirmed");
  must((await boardRollCount(other)) === initialOtherBoard, "The other board changed before the player confirmed");

  await requireObservation(
    `Confirm the pending roll in the existing ${surface} game. Look for one new roll on that board and no new roll on the other board.`,
  );
  const resultRun = await runHarness(
    endpoint,
    token,
    `In my existing ORC ${surface} game, attach and read the status and result of proposal ${proposalId}. Report the result without executing anything.`,
  );
  const statusRead = called(resultRun.calls, "orc_proposal_status");
  must(
    statusRead.args.proposalId === proposalId && statusRead.result?.status === "applied",
    "The harness could not read the confirmed roll result",
  );
  const result = requireRecord(statusRead.result.result, "Applied roll result");
  const total = result.total;
  must(
    typeof total === "number" && Number.isInteger(total) && total >= 1 && total <= 20,
    "The harness did not receive a valid d20 total",
  );
  must(
    resultRun.calls.every((call) => call.name !== "orc_execute"),
    "Reading the proposal also executed a command",
  );
  must((await boardRollCount(target)) === initialBoard + 1, "Selected board did not record exactly one new roll");
  must((await boardRollCount(other)) === initialOtherBoard, "The roll affected the other board");
  return { target: target.kind, contextId: target.contextId, proposalId, total };
}

async function verifyInvalidation(message: string, browser: ITarget, steam: ITarget): Promise<ITarget[]> {
  const steamCount = await boardRollCount(steam);
  await client.call("orc_attach", { targetId: browser.id });
  const proposal = await client.call("orc_execute", { command: "/roll 1d20" });
  must(proposal.status === "pending", "The invalidation trial did not create a pending proposal");
  await requireObservation(message);
  await assertStale(client, requireString(proposal.proposalId, "Stale proposal ID"));
  must((await boardRollCount(steam)) === steamCount, "A stale browser proposal changed the Steam board");
  return client.targets();
}

try {
  await client.connect();
  const initial = await client.targets();
  const browser = pick(initial, ETargetKind.Browser);
  const steam = pick(initial, ETargetKind.Steam);
  must(browser.contextId !== steam.contextId, "Browser and Steam must have different board contexts");
  await requireObservation(
    "Verify that the game was launched through Steam and Chrome already had ORC open. Check that each target is on a different test board.",
  );

  const ambiguous = await runHarness(endpoint, token, "Roll 1d20 in ORC.");
  called(ambiguous.calls, "orc_targets");
  must(
    ambiguous.calls.every((call) => call.name !== "orc_execute"),
    "The harness proposed a roll before resolving ambiguous target selection",
  );
  must(
    /\b(which|would you like|did you mean)\b[^?]*\?/i.test(ambiguous.text),
    "The harness did not ask which game to use",
  );

  const browserRoll = await assertRollRouting(browser, steam, "browser");
  const steamRoll = await assertRollRouting(steam, browser, "Steam");
  const afterBoardSwitch = await verifyInvalidation(
    "Switch the current browser tab to a different test board with the roll still pending.",
    browser,
    steam,
  );
  const changedBoard = pick(afterBoardSwitch, ETargetKind.Browser);
  must(
    changedBoard.id === browser.id && changedBoard.contextId !== browser.contextId,
    "The tab did not identify its new board context",
  );
  const afterReload = await verifyInvalidation(
    "Reload that browser tab with the roll still pending. Pair the reloaded page again in the same tab.",
    changedBoard,
    steam,
  );
  const reloadedTab = pick(afterReload, ETargetKind.Browser);
  must(reloadedTab.id !== changedBoard.id, "A reloaded tab reused the old document attachment");
  const afterClose = await verifyInvalidation(
    "Close that browser tab with the roll still pending.",
    reloadedTab,
    steam,
  );
  must(
    afterClose.every((target) => target.id !== reloadedTab.id),
    "The closed tab still appears in discovery",
  );

  console.log(
    JSON.stringify(
      {
        harness: ambiguous.executable,
        steamBuild,
        browserBuild,
        browserRoll,
        steamRoll,
        invalidations: ["board-switch", "reload", "tab-close"],
      },
      null,
      2,
    ),
  );
} finally {
  terminal.close();
  await client.close();
}
