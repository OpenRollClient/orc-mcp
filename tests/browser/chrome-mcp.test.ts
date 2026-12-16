import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { EChromeDiscoveryStatus, createChromeDiscovery } from "../../browser/chrome-mcp";

const chromeFixture = resolve(import.meta.dir, "chrome-fixture.ts");

describe("Chrome MCP discovery", () => {
  test("returns ORC page IDs and reuses the only matching open tab", async () => {
    const browser = createChromeDiscovery(process.execPath, [chromeFixture, "1"]);
    try {
      expect(await browser.list()).toEqual({ status: EChromeDiscoveryStatus.Ok, pageIds: [3] });
      expect(await browser.open()).toEqual({ status: EChromeDiscoveryStatus.Ok, pageIds: [3] });
    } finally {
      browser.close();
    }
  });

  test("opens the fixed ORC origin only when explicitly asked and no tab matches", async () => {
    const browser = createChromeDiscovery(process.execPath, [chromeFixture, "0"]);
    try {
      expect(await browser.list()).toEqual({ status: EChromeDiscoveryStatus.Ok, pageIds: [] });
      expect(await browser.open()).toEqual({ status: EChromeDiscoveryStatus.Ok, pageIds: [7] });
      expect(await browser.list()).toEqual({ status: EChromeDiscoveryStatus.Ok, pageIds: [7] });
    } finally {
      browser.close();
    }
  });

  test("returns the alternatives when several tabs match", async () => {
    const browser = createChromeDiscovery(process.execPath, [chromeFixture, "2"]);
    try {
      expect(await browser.open()).toEqual({ status: EChromeDiscoveryStatus.Ambiguous, pageIds: [3, 4] });
    } finally {
      browser.close();
    }
  });
});
