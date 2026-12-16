import { MCP_PROTOCOL_VERSION, readToolResult, requireRecord, requireString } from "./client";

const HARNESS_TIMEOUT_MS = 120_000;
const PROXY_HEADERS = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];

export interface IToolReceipt {
  name: string;
  args: Record<string, unknown>;
  result: Record<string, unknown> | null;
}

interface IHarnessTranscript {
  executable: string;
  text: string;
  calls: readonly IToolReceipt[];
}

function harnessArgs(endpoint: string): string[] {
  const configured = Bun.env.ORC_MCP_E2E_HARNESS_ARGV;
  if (configured) {
    const args: unknown = JSON.parse(configured);
    if (
      !Array.isArray(args) ||
      args.length === 0 ||
      !args.every((part: unknown) => typeof part === "string" && part.length > 0)
    ) {
      throw new Error("ORC_MCP_E2E_HARNESS_ARGV must be a JSON array of nonempty command arguments");
    }
    return args;
  }
  const config = JSON.stringify({ mcpServers: { orc: { type: "http", url: endpoint } } });
  return [
    "claude",
    "--print",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--mcp-config",
    config,
    "--tools",
    "",
    "--allowedTools",
    "mcp__orc__orc_targets,mcp__orc__orc_attach,mcp__orc__orc_status,mcp__orc__orc_commands,mcp__orc__orc_execute,mcp__orc__orc_proposal_status",
  ];
}

async function observeToolCall(body: string | undefined, response: Response, calls: IToolReceipt[]): Promise<void> {
  if (!body) return;
  const message = requireRecord(JSON.parse(body), "Harness MCP message");
  if (message.method !== "tools/call") return;
  const params = requireRecord(message.params, "Tool call params");
  const name = requireString(params.name, "Tool call name");
  const args = requireRecord(params.arguments ?? {}, "Tool call arguments");
  let result = null;
  if (response.ok && response.headers.get("content-type")?.includes("application/json")) {
    try {
      result = readToolResult(await response.clone().json(), name);
    } catch {
      calls.push({ name, args, result: null });
      return;
    }
  }
  calls.push({ name, args, result });
}

export async function runHarness(brokerEndpoint: string, token: string, prompt: string): Promise<IHarnessTranscript> {
  const calls: IToolReceipt[] = [];
  const sessions = new Map<string, string>();
  const authorization = `Bearer ${token}`;
  const path = `/mcp/${crypto.randomUUID()}`;
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 1024 * 1024,
    async fetch(request) {
      if (new URL(request.url).pathname !== path) return new Response(null, { status: 404 });
      const body = request.method === "POST" ? await request.text() : undefined;
      const headers = new Headers({ authorization });
      for (const name of PROXY_HEADERS) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      const result = await fetch(brokerEndpoint, {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: request.signal,
      });
      const session = result.headers.get("mcp-session-id") ?? headers.get("mcp-session-id");
      if (session && result.ok) {
        if (request.method === "DELETE") sessions.delete(session);
        else sessions.set(session, headers.get("mcp-protocol-version") ?? MCP_PROTOCOL_VERSION);
      }
      await observeToolCall(body, result, calls);
      return result;
    },
  });

  try {
    const endpoint = new URL(path, proxy.url).href;
    const argv = harnessArgs(endpoint);
    const executable = requireString(argv[0], "Harness executable");
    const env = { ...Bun.env };
    delete env.ORC_MCP_TOKEN;
    const subprocess = Bun.spawn(argv, {
      env: { ...env, ORC_MCP_E2E_ENDPOINT: endpoint, ORC_MCP_E2E_PROMPT: prompt },
      stdin: new Blob([prompt]),
      stdout: "pipe",
      stderr: "inherit",
      signal: AbortSignal.timeout(HARNESS_TIMEOUT_MS),
    });
    const text = await new Response(subprocess.stdout).text();
    const exit = await subprocess.exited;
    if (exit !== 0) throw new Error(`${executable} exited with status ${exit}`);
    return { executable, text: text.trim(), calls };
  } finally {
    proxy.stop(true);
    await Promise.allSettled(
      [...sessions].map(async ([session, version]) => {
        const result = await fetch(brokerEndpoint, {
          method: "DELETE",
          headers: { authorization, "mcp-session-id": session, "mcp-protocol-version": version },
          signal: AbortSignal.timeout(3_000),
        });
        await result.body?.cancel();
      }),
    );
  }
}
