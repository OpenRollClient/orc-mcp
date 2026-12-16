import { ETargetKind, isRecord } from "../../src/protocol";

export { ETargetKind } from "../../src/protocol";

const ACCEPT = "application/json, text/event-stream";
export const MCP_PROTOCOL_VERSION = "2025-11-25";
const REQUEST_TIMEOUT_MS = 10_000;

export interface ITarget {
  id: string;
  kind: ETargetKind;
  contextId: string;
  label: string;
}

export function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${field} must be an object`);
  return value;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${field} must be a nonempty string`);
  return value;
}

export class McpToolError extends Error {
  constructor(
    name: string,
    readonly code: string,
    message: string,
  ) {
    super(`${name}: ${message}`);
  }
}

export function readToolResult(response: unknown, name: string): Record<string, unknown> {
  const reply = requireRecord(response, "MCP response");
  if (reply.error) {
    const error = requireRecord(reply.error, "MCP error");
    throw new Error(`${name}: ${requireString(error.message, "MCP error message")}`);
  }
  const result = requireRecord(reply.result, "MCP result");
  if (result.isError === true) {
    const failure = requireRecord(result.structuredContent, "MCP tool error");
    throw new McpToolError(
      name,
      requireString(failure.code, "MCP tool error code"),
      requireString(failure.message, "MCP tool error message"),
    );
  }
  return requireRecord(result.structuredContent, `${name} result`);
}

export class McpClient {
  private nextId = 0;
  private session = "";
  private version = MCP_PROTOCOL_VERSION;

  constructor(
    private readonly endpoint: string,
    private readonly token: string,
  ) {}

  async connect(): Promise<void> {
    const response = await this.send("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "orc-mcp-e2e", version: "1.0.0" },
    });
    this.session = requireString(response.headers.get("mcp-session-id"), "MCP session ID");
    const reply = requireRecord(await response.json(), "MCP initialize response");
    const result = requireRecord(reply.result, "MCP initialize result");
    this.version = requireString(result.protocolVersion, "MCP protocol version");
    await this.send("notifications/initialized", {}, false);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const response = await this.send("tools/call", { name, arguments: args });
    return readToolResult(await response.json(), name);
  }

  async targets(): Promise<ITarget[]> {
    const result = await this.call("orc_targets");
    if (!Array.isArray(result.targets)) throw new Error("Target discovery must return a targets array");
    return result.targets.map((entry: unknown) => {
      const target = requireRecord(entry, "ORC target");
      if (target.kind !== ETargetKind.Steam && target.kind !== ETargetKind.Browser)
        throw new Error("Unknown target kind");
      return {
        id: requireString(target.id, "Target ID"),
        contextId: requireString(target.contextId, "Target context ID"),
        kind: target.kind,
        label: typeof target.label === "string" ? target.label : "",
      };
    });
  }

  async status(target: ITarget): Promise<Record<string, unknown>> {
    await this.call("orc_attach", { targetId: target.id });
    return this.call("orc_status");
  }

  async close(): Promise<void> {
    if (!this.session) return;
    const response = await fetch(this.endpoint, {
      method: "DELETE",
      headers: this.headers(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    this.session = "";
  }

  private headers(): Headers {
    const headers = new Headers({
      accept: ACCEPT,
      "content-type": "application/json",
      authorization: `Bearer ${this.token}`,
    });
    if (this.session) {
      headers.set("mcp-session-id", this.session);
      headers.set("mcp-protocol-version", this.version);
    }
    return headers;
  }

  private async send(method: string, params: Record<string, unknown>, reply = true): Promise<Response> {
    const body = { jsonrpc: "2.0", method, params, ...(reply ? { id: ++this.nextId } : {}) };
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`${method}: MCP HTTP ${response.status}`);
    return response;
  }
}
