#!/usr/bin/env bun

import { DEFAULT_BROKER_PORT, startBroker } from "./server.js";
import { startStdioProxy } from "./stdio.js";

import { createChromeDiscovery } from "../browser/chrome-mcp.js";

const action = process.argv[2];

if (action === "--help" || action === "-h") {
  console.log(
    "orc-mcp serve   Start the local game broker\norc-mcp         Connect an MCP client over stdio\norc-mcp token   Generate a pairing token",
  );
} else if (action === "token") {
  console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"));
} else if (action === "serve" || action === undefined) {
  const token = Bun.env.ORC_MCP_TOKEN ?? "";
  const port = Number(Bun.env.ORC_MCP_PORT ?? DEFAULT_BROKER_PORT);
  if (token.length < 32 || !/^[\x21-\x7e]+$/.test(token) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error("Configure ORC_MCP_TOKEN and an optional ORC_MCP_PORT. Use orc-mcp token to generate a token.");
    process.exitCode = 1;
  } else if (action === "serve") {
    const command = Bun.env.ORC_MCP_CHROME_COMMAND;
    const browser = command === undefined || command === "" ? undefined : createChromeDiscovery(command);
    try {
      const broker = startBroker({ port, token, ...(browser === undefined ? {} : { browser }) });
      const stop = () => {
        browser?.close();
        broker.stop();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      console.error(`ORC MCP broker listening on 127.0.0.1:${broker.port}.`);
    } catch {
      browser?.close();
      console.error(`Could not start the ORC MCP broker on 127.0.0.1:${port}.`);
      process.exitCode = 1;
    }
  } else {
    try {
      await startStdioProxy(port, token);
    } catch {
      console.error(
        `Could not connect to the ORC MCP broker on 127.0.0.1:${port}. Start orc-mcp serve and check the pairing token.`,
      );
      process.exitCode = 1;
    }
  }
} else {
  console.error("Use orc-mcp --help for supported commands.");
  process.exitCode = 1;
}
