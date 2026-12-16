import {
  createMcpHandler,
  isLegacyRequest,
} from "@modelcontextprotocol/server";
import type { ITargetSocketData } from "./targets.js";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

import { matchesToken, TargetRegistry } from "./targets.js";
import {
  modernServer,
  registerTools,
  SERVER_ID,
  SERVER_OPTIONS,
} from "./tools.js";

const MAX_SESSIONS = 32;
const SESSION_IDLE_MS = 3_600_000;
const TARGET_ORIGINS = new Set([
  "http://orc.localhost",
  "https://orc.localhost",
  "orc://localhost",
  "tauri://localhost",
]);
const CHROME_EXTENSION = /^chrome-extension:\/\/[a-p]{32}$/;

interface IMcpSession {
  readonly transport: WebStandardStreamableHTTPServerTransport;
  touched: number;
}

export interface IBrowserDiscovery {
  list(): Promise<unknown>;
  open(): Promise<unknown>;
}

export interface IBrokerOptions {
  readonly port: number;
  readonly token: string;
  readonly browser?: IBrowserDiscovery;
}

export interface IBroker {
  readonly port: number;
  stop(closeActiveConnections?: boolean): void;
}

export const DEFAULT_BROKER_PORT = 23_176;

export function startBroker({ port, token, browser }: IBrokerOptions): IBroker {
  if (token.length < 32 || !/^[\x21-\x7e]+$/.test(token))
    throw new Error(
      "ORC_MCP_TOKEN must contain at least 32 non-space ASCII characters.",
    );
  const targets = new TargetRegistry(token);
  const sessions = new Map<string, IMcpSession>();
  let initializing = 0;
  const scope = crypto.randomUUID();
  const modern = createMcpHandler(() => modernServer(targets, browser, scope), {
    legacy: "reject",
  });

  const server = Bun.serve<ITargetSocketData>({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 30,
    maxRequestBodySize: 65_536,
    websocket: targets.websocket(),
    async fetch(request, server) {
      const host = request.headers.get("host");
      if (
        host !== `127.0.0.1:${server.port}` &&
        host !== `localhost:${server.port}`
      )
        return new Response("Host refused", { status: 403 });
      const origin = request.headers.get("origin");
      const path = new URL(request.url).pathname;

      if (path === "/target") {
        if (
          origin !== null &&
          !TARGET_ORIGINS.has(origin) &&
          !CHROME_EXTENSION.test(origin)
        )
          return new Response("Origin refused", { status: 403 });
        if (
          server.upgrade(request, {
            data: { registrationTimer: undefined, target: undefined },
          })
        )
          return undefined;
        return new Response("A WebSocket connection is required", {
          status: 400,
        });
      }

      if (path !== "/mcp") return new Response("Not found", { status: 404 });
      if (origin !== null)
        return new Response("Origin refused", { status: 403 });
      const authorization = request.headers.get("authorization");
      if (
        authorization === null ||
        !authorization.startsWith("Bearer ") ||
        !matchesToken(token, authorization.slice(7))
      ) {
        return new Response("Authentication required", {
          status: 401,
          headers: { "WWW-Authenticate": "Bearer" },
        });
      }
      return (await isLegacyRequest(request.clone()))
        ? handleMcp(request)
        : modern.fetch(request);
    },
  });

  const reap = setInterval(() => {
    const threshold = Date.now() - SESSION_IDLE_MS;
    for (const session of sessions.values())
      if (session.touched <= threshold) void session.transport.close();
  }, 60_000);
  reap.unref();

  return {
    port: server.port ?? port,
    stop(closeActiveConnections = true) {
      clearInterval(reap);
      for (const session of sessions.values()) void session.transport.close();
      void server.stop(closeActiveConnections);
    },
  };

  async function handleMcp(request: Request): Promise<Response> {
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId !== null) {
      const session = sessions.get(sessionId);
      if (session === undefined)
        return rpcError(404, -32001, "Unknown MCP session");
      session.touched = Date.now();
      return session.transport.handleRequest(request);
    }

    if (request.method !== "POST")
      return rpcError(400, -32000, "Initialize MCP first");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return rpcError(400, -32700, "Invalid JSON");
    }
    if (!isInitializeRequest(body))
      return rpcError(400, -32000, "Initialize MCP first");
    if (sessions.size + initializing >= MAX_SESSIONS)
      return rpcError(503, -32000, "Too many MCP sessions");

    initializing++;
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, touched: Date.now() });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
      enableJsonResponse: true,
      keepAliveMs: 10_000,
    });
    const mcp = new Server(SERVER_ID, SERVER_OPTIONS);
    registerTools(mcp, targets, browser);
    mcp.onclose = () => {
      if (transport.sessionId !== undefined)
        sessions.delete(transport.sessionId);
    };

    try {
      await mcp.connect(transport);
      const response = await transport.handleRequest(request, {
        parsedBody: body,
      });
      if (!response.ok) await transport.close();
      return response;
    } finally {
      initializing--;
    }
  }
}

function rpcError(status: number, code: number, message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code, message }, id: null },
    { status },
  );
}
