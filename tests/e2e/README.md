# Verify a harness selects the running ORC game

From the MCP workspace, `bun run test:e2e` exercises the real broker over MCP and WebSocket with disposable target fixtures. It verifies attachment and board context isolation.

## Live Steam and browser acceptance

1. Run the local broker with `bun run orc-mcp serve` in the installation folder (or `bun dist/src/cli.js serve` in the built source checkout) and set `ORC_MCP_TOKEN` in the test terminal to the same pairing credential. Keep the credential out of the receipt.
2. Launch a build containing the MCP adapter through Steam. Open a different test board in an existing Chrome tab with the ORC extension enabled. Pair both games and leave them open.
3. Set `ORC_MCP_E2E_STEAM_BUILD` and `ORC_MCP_E2E_BROWSER_BUILD` to the versions or build IDs under test. Set `ORC_MCP_E2E_BROKER_URL` if the broker uses a different loopback port.
4. In an interactive terminal, run `bun run test:e2e:live`. The default harness is an authenticated local Claude Code CLI. This launch sends prompts through that account. To test another harness, set `ORC_MCP_E2E_HARNESS_ARGV` to a JSON array containing the executable and its arguments. The wrapper receives the prompt via stdin and `ORC_MCP_E2E_PROMPT`, and the temporary Streamable HTTP URL in `ORC_MCP_E2E_ENDPOINT`. Its stdout should contain the harness's text reply.
5. Follow the terminal instructions to observe the two test boards and confirm only the requested roll in the selected game. Leave each invalidation proposal pending until the requested board switch, reload, or tab closure. Save the final receipt with the verified builds.

The live runner records the actual MCP tool calls and checks the attached target, proposal result, and roll count on both boards. The operator witnesses the game UI and the preexisting Chrome tab. The live test needs the packaged Steam build, extension, and harness access in the environment where the broker runs.
