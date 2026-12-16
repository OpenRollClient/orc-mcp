import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { ORC_ORIGIN, isOrcPage } from "./protocol.js";

const CHROME_MCP_ARGS = ["--autoConnect", "--experimentalStructuredContent", "--no-javascript-evaluation"];
const TOOL_TIMEOUT_MS = 30_000;

export enum EChromeDiscoveryStatus {
  Ok = "ok",
  Unavailable = "unavailable",
  Ambiguous = "ambiguous",
}

export interface IChromeDiscoveryResult {
  status: EChromeDiscoveryStatus;
  pageIds: readonly number[];
}

export interface IChromeDiscovery {
  list(): Promise<IChromeDiscoveryResult>;
  open(): Promise<IChromeDiscoveryResult>;
  close(): void;
}

enum EChromeTool {
  ListPages = "list_pages",
  NewPage = "new_page",
  SelectPage = "select_page",
}

const UNAVAILABLE: IChromeDiscoveryResult = { status: EChromeDiscoveryStatus.Unavailable, pageIds: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pageIdsFrom(content: unknown): number[] | undefined {
  if (!isRecord(content) || !Array.isArray(content.pages)) return;
  const pageIds = new Set<number>();
  for (const page of content.pages) {
    if (!isRecord(page) || typeof page.id !== "number" || !Number.isSafeInteger(page.id) || page.id < 0) continue;
    if (isOrcPage(page.url)) pageIds.add(page.id);
  }
  return [...pageIds];
}

export function createChromeDiscovery(command: string, args: string[] = CHROME_MCP_ARGS): IChromeDiscovery {
  let client: Client | undefined;
  let closed = false;
  let tail: Promise<void> = Promise.resolve();

  async function call(name: EChromeTool, parameters: Record<string, unknown> = {}): Promise<IChromeDiscoveryResult> {
    if (closed) return UNAVAILABLE;
    try {
      if (!client) {
        client = new Client({ name: "orc-mcp-chrome", version: "0.1.0" }, { capabilities: {} });
        await client.connect(
          new StdioClientTransport({
            command,
            args,
            env: { CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: "1", CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" },
            stderr: "ignore",
          }),
          { timeout: TOOL_TIMEOUT_MS },
        );
      }
      const result = await client.callTool({ name, arguments: parameters }, undefined, { timeout: TOOL_TIMEOUT_MS });
      if (result.isError) return UNAVAILABLE;
      const pageIds = pageIdsFrom(result.structuredContent);
      return pageIds === undefined ? UNAVAILABLE : { status: EChromeDiscoveryStatus.Ok, pageIds };
    } catch {
      await client?.close().catch(() => undefined);
      client = undefined;
      return UNAVAILABLE;
    }
  }

  function serial(run: () => Promise<IChromeDiscoveryResult>): Promise<IChromeDiscoveryResult> {
    const result = tail.then(run);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    list: () => serial(() => call(EChromeTool.ListPages)),
    open: () =>
      serial(async () => {
        const result = await call(EChromeTool.ListPages);
        if (result.status !== EChromeDiscoveryStatus.Ok) return result;
        if (result.pageIds.length > 1) return { status: EChromeDiscoveryStatus.Ambiguous, pageIds: result.pageIds };
        const [pageId] = result.pageIds;
        if (pageId !== undefined) return call(EChromeTool.SelectPage, { pageId, bringToFront: true });
        return call(EChromeTool.NewPage, { url: ORC_ORIGIN });
      }),
    close() {
      closed = true;
      void client?.close().catch(() => undefined);
    },
  };
}
