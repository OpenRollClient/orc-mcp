# ORC MCP

Connect an MCP harness to the Core command dispatcher in a paired Steam game or Chrome tab. The broker runs on the player's computer with Bun 1.4.5. In-game confirmation authorizes effects.

## Setup

[Setup guide](https://openrollclient.github.io/orc-mcp/) · [Test procedure](tests/e2e/README.md)

Version 0.2.0 supports [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/lifecycle) and legacy initialization through 2025-11-25 over stdio and Streamable HTTP. Full live Steam and Chrome acceptance and formal conformance remain pending.

With Bun 1.4.5, run `bun add @openrollclient/mcp` in a dedicated folder. Run `bun run orc-mcp --help` there to check the installation. For stdio, launch `bun run orc-mcp` in that folder and supply the token privately through the client environment.

Modern clients may discover or call tools directly. Use `orc_targets`, then `orc_attach` with the selected targetId. Send the same targetId and returned attachment on every status, commands, execute and proposal-status call. Reattach after changing boards or restarting the broker. Keep the same requestId for a retry of the same operation only. Legacy clients retain their selection per session.

Build from this repository with Bun 1.4.5. From source, replace `bun run orc-mcp` below with `bun dist/src/cli.js`.

```sh
bun install --frozen-lockfile
bun run build
bun run build:browser
bun dist/src/cli.js --help
```

Generate a secret with `bun run orc-mcp token`. Set `ORC_MCP_TOKEN` in the broker and local MCP client's environment, then run `bun run orc-mcp serve`. Use the same secret to pair each selected game through ORC. The Steam and Chrome adapters use port `23176`. Use `ORC_MCP_PORT` when running isolated broker tests.

Configure a local harness either to launch `bun run orc-mcp` over stdio or to connect to `http://127.0.0.1:23176/mcp` over Streamable HTTP with the broker's bearer token. Each client has its own attachment. Give the harness the surface or board you want to use when several games are open.

In a Steam build that includes the bridge, open Settings → Advanced Extra → MCP access. Enter the broker's pairing token and choose **Enable MCP access**. Keep the game open on the board you want the harness to use.

Chrome pairing uses the ORC browser extension shipped with the package. For a registry install, run this in the installation folder and load the printed folder as an unpacked extension.

```sh
bun -e "console.log(Bun.fileURLToPath(new URL('../../browser-dist/', import.meta.resolve('@openrollclient/mcp'))))"
```

In the already-open ORC tab, go to Settings → Advanced Extra → MCP access and choose **Enable MCP access**. Enter the broker's token in the extension popup and choose **Pair this tab**.

When working from source, run `bun run build:browser` in the package directory and load the generated `browser-dist` folder. For a local development build, run `bun run build:browser --dev-origin http://localhost:5173` and load `browser-dist-dev`.

You can also set `ORC_MCP_CHROME_COMMAND` to an installed `chrome-devtools-mcp` executable. If Chrome accepts the connection, the optional tools can discover or open ORC pages. Each tab pairs through the extension before it can accept game commands.

## Tools

| Tool                  | Use                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `orc_targets`         | List the paired live Steam and browser targets.                                                      |
| `orc_attach`          | Select one target by `targetId`.                                                                     |
| `orc_status`          | Read status for the attached target.                                                                 |
| `orc_commands`        | Discover exposed Core commands.                                                                      |
| `orc_execute`         | Send `command`, such as `/roll 1d20`. Reuse an optional `requestId` for retries of the same command. |
| `orc_proposal_status` | Read the outcome of `proposalId` after the player responds.                                          |
| `orc_browser_pages`   | Discover ORC pages in the connected Chrome profile when configured.                                  |
| `orc_browser_open`    | Focus an existing ORC page or open the ORC homepage when configured.                                 |

The first exposed command is a public dice roll. ORC asks the player to confirm it in the attached game. When a target changes boards, the previous selection and any pending proposals expire. An optional label shared during pairing describes that game context and clears on a board change. Signing out or closing the target ends pairing.

Run the broker on the desktop host that can reach the Steam and Chrome instances. A hosted harness needs a separate authorized route, such as ChatGPT's Secure MCP Tunnel targeting the same stdio launcher or a Streamable HTTP endpoint that can reach the broker. [ChatGPT MCP connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [Claude remote MCP connection guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

## Package checks

```sh
bun run typecheck
bun test
bun pm pack
```

Packing builds the CLI, typed broker entry point, and production Chrome extension. Steam ships its bridge with the game.

### Release parity

Run `bun verify-release.mjs --candidate` before publishing and `bun run verify:release` against the published version. The candidate check also runs through prepublishOnly. Both commands require Bun 1.4.5 and tar. If generated output exists, rebuild both the broker and extension before retrying a drift failure.

The gate compares clean output with the installed archive, checks the file list and extension origin, and runs the installed broker over HTTP and stdio using two simulated game targets. The registry check also verifies SHA-512. Record real game pairing separately using [live acceptance](tests/e2e/README.md).
