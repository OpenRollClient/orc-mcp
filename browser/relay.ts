import type { IBrowserContext, IBrowserRegistration } from "./protocol";

import {
  EBrowserMessage,
  EBrowserStatus,
  isBrowserContext,
  isBrowserRegistration,
  isBrowserRequest,
  isBrowserResponse,
  isMessage,
} from "./protocol";

const PAIR_TIMEOUT_MS = 25_000;
const BROKER_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 20_000;
const MESSAGE_LIMIT = 65_536;
const REQUEST_LIMIT = 128;
const REQUEST_TIMEOUT_MS = 30_000;

export interface IBrowserRelay {
  receive(message: unknown): void;
  close(): void;
}

interface IBrowserRelayOptions {
  url: string;
  token: string;
  sendToTab(message: unknown): void;
  onStatus(status: EBrowserStatus): void;
}

function contextDescriptor(context: IBrowserRegistration | IBrowserContext) {
  return context.label === undefined
    ? { contextId: context.contextId }
    : { contextId: context.contextId, label: context.label };
}

export function createBrowserRelay(options: IBrowserRelayOptions): IBrowserRelay {
  let socket: WebSocket | undefined;
  let context: IBrowserRegistration | IBrowserContext | undefined;
  let registeredContext: IBrowserRegistration | IBrowserContext | undefined;
  let active = false;
  let closed = false;
  let ping: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const inFlight = new Map<string, number>();

  function finish(status: EBrowserStatus): void {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    clearInterval(ping);
    inFlight.clear();
    socket?.close();
    options.onStatus(status);
    options.sendToTab({ type: EBrowserMessage.Disconnected });
  }

  function transmit(payload: unknown): void {
    if (socket?.readyState !== WebSocket.OPEN) return;
    const data = JSON.stringify(payload);
    if (data.length <= MESSAGE_LIMIT) socket.send(data);
  }

  function connect(registration: IBrowserRegistration): void {
    context = registration;
    clearTimeout(deadline);
    deadline = setTimeout(() => finish(EBrowserStatus.Failed), BROKER_TIMEOUT_MS);
    socket = new WebSocket(options.url);
    socket.onopen = () => {
      registeredContext = context;
      transmit({
        type: EBrowserMessage.Register,
        kind: "browser",
        token: options.token,
        id: registration.id,
        ...contextDescriptor(context ?? registration),
      });
    };
    socket.onclose = () => finish(EBrowserStatus.Failed);
    socket.onerror = () => finish(EBrowserStatus.Failed);
    socket.onmessage = (event) => {
      if (closed || typeof event.data !== "string" || event.data.length > MESSAGE_LIMIT) return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        finish(EBrowserStatus.Failed);
        return;
      }
      if (isMessage(message, EBrowserMessage.Registered) && !active) {
        active = true;
        if (context && context !== registeredContext)
          transmit({ type: EBrowserMessage.Context, ...contextDescriptor(context) });
        clearTimeout(deadline);
        ping = setInterval(() => transmit({ type: EBrowserMessage.Ping }), PING_INTERVAL_MS);
        options.onStatus(EBrowserStatus.Connected);
        options.sendToTab({ type: EBrowserMessage.Connected });
        return;
      }
      if (!active || !isBrowserRequest(message) || inFlight.has(message.id)) return;
      if (message.contextId !== context?.contextId) {
        transmit({
          type: EBrowserMessage.Response,
          id: message.id,
          error: { code: "stale_context", message: "That ORC tab changed boards." },
        });
        return;
      }
      const now = Date.now();
      for (const [requestId, expires] of inFlight) if (expires <= now) inFlight.delete(requestId);
      if (inFlight.size >= REQUEST_LIMIT) {
        transmit({
          type: EBrowserMessage.Response,
          id: message.id,
          error: { code: "busy", message: "That ORC tab is handling too many requests." },
        });
        return;
      }
      inFlight.set(message.id, now + REQUEST_TIMEOUT_MS);
      options.sendToTab({
        type: EBrowserMessage.Request,
        id: message.id,
        contextId: message.contextId,
        method: message.method,
        params: message.params,
      });
    };
  }

  deadline = setTimeout(() => finish(EBrowserStatus.Failed), PAIR_TIMEOUT_MS);
  return {
    close: () => finish(EBrowserStatus.Unpaired),
    receive(message) {
      if (closed) return;
      if (isMessage(message, EBrowserMessage.Disconnect)) {
        finish(EBrowserStatus.Unpaired);
      } else if (!socket && isBrowserRegistration(message)) {
        connect(message);
      } else if (isBrowserContext(message) && socket) {
        if (context?.contextId !== message.contextId) inFlight.clear();
        context = message;
        if (active) transmit({ type: EBrowserMessage.Context, ...contextDescriptor(message) });
      } else if (active && isBrowserResponse(message)) {
        const expires = inFlight.get(message.id);
        inFlight.delete(message.id);
        if (!expires || expires <= Date.now()) return;
        if (message.error !== undefined) {
          transmit({
            type: EBrowserMessage.Response,
            id: message.id,
            error: { code: message.error.code, message: message.error.message },
          });
        } else {
          transmit({ type: EBrowserMessage.Response, id: message.id, result: message.result });
        }
      }
    },
  };
}
