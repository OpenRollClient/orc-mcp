import type { ServerWebSocket } from "bun";

import { expect, test } from "bun:test";

import { EBrowserMessage, EBrowserStatus, ETargetMethod } from "../../browser/protocol";
import { createBrowserRelay } from "../../browser/relay";

function createQueue() {
  const pending: unknown[] = [];
  let awaiting: ((value: unknown) => void) | undefined;
  return {
    push(value: unknown) {
      if (!awaiting) {
        pending.push(value);
        return;
      }
      const notify = awaiting;
      awaiting = undefined;
      notify(value);
    },
    next(): Promise<unknown> {
      if (pending.length > 0) return Promise.resolve(pending.shift());
      return new Promise((resolve) => {
        awaiting = resolve;
      });
    },
  };
}

function targetRequest(id: string, contextId: string) {
  return {
    type: EBrowserMessage.Request,
    id,
    contextId,
    method: ETargetMethod.Execute,
    params: { line: "/roll 1d20" },
  };
}

test("routes matching requests and closes the broker when the opted-in page disconnects", async () => {
  const browser = createQueue();
  const broker = createQueue();
  const accepted = Promise.withResolvers<ServerWebSocket<undefined>>();
  const kicked = Promise.withResolvers<void>();
  const server = Bun.serve<undefined>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, server) {
      if (!server.upgrade(request, { data: undefined })) return new Response(null, { status: 400 });
    },
    websocket: {
      open(socket) {
        accepted.resolve(socket);
      },
      message(_socket, message) {
        if (typeof message === "string") broker.push(JSON.parse(message));
      },
      close() {
        kicked.resolve();
      },
    },
  });
  const token = "digitally-generated-pairing-token";
  const relay = createBrowserRelay({
    url: `ws://127.0.0.1:${server.port}/target`,
    token,
    sendToTab: browser.push,
    onStatus() {},
  });
  try {
    relay.receive({ type: EBrowserMessage.Register, id: "tab-1", contextId: "board-1" });
    const socket = await accepted.promise;
    expect(await broker.next()).toEqual({
      type: EBrowserMessage.Register,
      kind: "browser",
      token,
      id: "tab-1",
      contextId: "board-1",
    });

    relay.receive({ type: EBrowserMessage.Context, contextId: "board-2" });
    socket.send(JSON.stringify({ type: EBrowserMessage.Registered }));
    expect(await broker.next()).toEqual({ type: EBrowserMessage.Context, contextId: "board-2" });
    expect(await browser.next()).toEqual({ type: EBrowserMessage.Connected });

    socket.send(JSON.stringify(targetRequest("before-change", "board-2")));
    expect(await browser.next()).toEqual(targetRequest("before-change", "board-2"));
    relay.receive({ type: EBrowserMessage.Context, contextId: "board-3", label: "Shared board" });
    relay.receive({ type: EBrowserMessage.Response, id: "before-change", result: "stale result" });
    expect(await broker.next()).toEqual({ type: EBrowserMessage.Context, contextId: "board-3", label: "Shared board" });

    socket.send(JSON.stringify(targetRequest("old-context", "board-2")));
    expect(await broker.next()).toMatchObject({
      type: EBrowserMessage.Response,
      id: "old-context",
      error: { code: "stale_context" },
    });

    socket.send(JSON.stringify(targetRequest("new-context", "board-3")));
    expect(await browser.next()).toEqual(targetRequest("new-context", "board-3"));
    relay.receive({ type: EBrowserMessage.Response, id: "new-context", result: { total: 13 } });
    expect(await broker.next()).toEqual({ type: EBrowserMessage.Response, id: "new-context", result: { total: 13 } });

    relay.receive({ type: EBrowserMessage.Disconnect });
    expect(await browser.next()).toEqual({ type: EBrowserMessage.Disconnected });
    await kicked.promise;
  } finally {
    relay.close();
    await server.stop(true);
  }
});

test("reports a failed pairing when the local broker rejects registration", async () => {
  const browser = createQueue();
  const status = createQueue();
  const server = Bun.serve<undefined>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, server) {
      if (!server.upgrade(request, { data: undefined })) return new Response(null, { status: 400 });
    },
    websocket: {
      message(socket) {
        socket.close(1008, "Invalid token");
      },
    },
  });
  const relay = createBrowserRelay({
    url: `ws://127.0.0.1:${server.port}/target`,
    token: "an-incorrect-pairing-token-does-not-register",
    sendToTab: browser.push,
    onStatus: status.push,
  });
  try {
    relay.receive({ type: EBrowserMessage.Register, id: "tab-1", contextId: "board-1" });
    expect(await status.next()).toBe(EBrowserStatus.Failed);
    expect(await browser.next()).toEqual({ type: EBrowserMessage.Disconnected });
  } finally {
    relay.close();
    await server.stop(true);
  }
});
