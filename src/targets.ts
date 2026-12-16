import type { ServerWebSocket, WebSocketHandler } from "bun";

import type { ITargetDescriptor, ITargetReply, ITargetRequest, ETargetMethod } from "./protocol.js";

import { timingSafeEqual } from "node:crypto";

import { isIdentifier, isRecord, isTargetKind, parseLabel, targetError } from "./protocol.js";

const REGISTRATION_TIMEOUT_MS = 5_000;
const REPLY_TIMEOUT_MS = 15_000;
const MAX_PENDING = 16;
const MAX_SOCKETS = 64;

interface IPendingReply {
  readonly finish: (reply: ITargetReply) => void;
}

interface ITargetConnection {
  readonly socket: ServerWebSocket<ITargetSocketData>;
  readonly pending: Map<string, IPendingReply>;
  descriptor: ITargetDescriptor;
  revision: number;
}

export interface ITargetSocketData {
  registrationTimer: Timer | undefined;
  target: ITargetConnection | undefined;
}

export interface ITargetSelection {
  readonly id: string;
  readonly revision: number;
}

export function matchesToken(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  const reply = Buffer.from(actual);
  const secret = Buffer.from(expected);
  return reply.length === secret.length && timingSafeEqual(secret, reply);
}

export class TargetRegistry {
  private readonly targets = new Map<string, ITargetConnection>();
  private readonly sockets = new Set<ServerWebSocket<ITargetSocketData>>();
  private nextRevision = 0;

  constructor(private readonly token: string) {}

  list(): ITargetDescriptor[] {
    return [...this.targets.values()].map((target) => target.descriptor);
  }

  select(id: string): ITargetSelection | undefined {
    const target = this.targets.get(id);
    return target === undefined ? undefined : { id, revision: target.revision };
  }

  describe(selection: ITargetSelection): ITargetDescriptor | undefined {
    const target = this.targets.get(selection.id);
    return target?.revision === selection.revision ? target.descriptor : undefined;
  }

  call(
    selection: ITargetSelection,
    method: ETargetMethod,
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<ITargetReply> {
    const target = this.targets.get(selection.id);
    if (target?.revision !== selection.revision) return Promise.resolve(this.disconnected());
    if (signal.aborted) return Promise.resolve(this.cancelled());
    if (target.pending.size >= MAX_PENDING) return Promise.resolve(targetError("target_busy", "The game is busy."));

    const id = crypto.randomUUID();
    const request: ITargetRequest = { type: "request", id, contextId: target.descriptor.contextId, method, params };
    return new Promise((resolve) => {
      const finish = (reply: ITargetReply) => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", onAbort);
        target.pending.delete(id);
        resolve(reply);
      };
      const onAbort = () => finish(this.cancelled());
      const timeout = setTimeout(
        () => finish(targetError("target_timeout", "The game did not respond.")),
        REPLY_TIMEOUT_MS,
      );
      target.pending.set(id, { finish });
      signal.addEventListener("abort", onAbort, { once: true });
      if (target.socket.sendText(JSON.stringify(request)) === 0) finish(this.disconnected());
    });
  }

  websocket(): WebSocketHandler<ITargetSocketData> {
    return {
      maxPayloadLength: 65_536,
      closeOnBackpressureLimit: true,
      sendPings: true,
      open: (socket) => this.open(socket),
      message: (socket, input) => this.receive(socket, input),
      close: (socket) => this.drop(socket),
    };
  }

  private open(socket: ServerWebSocket<ITargetSocketData>): void {
    if (this.sockets.size >= MAX_SOCKETS) {
      socket.close(1013, "Too many connections");
      return;
    }
    this.sockets.add(socket);
    socket.data.registrationTimer = setTimeout(() => socket.close(1008, "Pairing timed out"), REGISTRATION_TIMEOUT_MS);
  }

  private receive(socket: ServerWebSocket<ITargetSocketData>, input: string | Buffer): void {
    let message: unknown;
    try {
      if (typeof input === "string") message = JSON.parse(input);
    } catch {
      socket.close(1008, "Invalid target message");
      return;
    }
    if (!isRecord(message)) {
      socket.close(1008, "Invalid target message");
      return;
    }

    const target = socket.data.target;
    if (target === undefined) {
      this.register(socket, message);
      return;
    }

    switch (message.type) {
      case "context":
        this.update(target, message);
        break;
      case "response":
        this.reply(target, message);
        break;
      case "ping":
        socket.sendText('{"type":"pong"}');
        break;
      default:
        socket.close(1008, "Invalid target message");
    }
  }

  private register(socket: ServerWebSocket<ITargetSocketData>, message: Record<string, unknown>): void {
    const { token, kind, id, contextId } = message;
    if (
      message.type !== "register" ||
      !matchesToken(this.token, token) ||
      !isTargetKind(kind) ||
      !isIdentifier(id) ||
      !isIdentifier(contextId) ||
      this.targets.has(id)
    ) {
      socket.close(1008, "Target pairing refused");
      return;
    }

    const label = parseLabel(message.label);
    const descriptor = { id, kind, contextId, ...(label === undefined ? {} : { label }) };
    const target = { socket, descriptor, pending: new Map<string, IPendingReply>(), revision: ++this.nextRevision };
    this.targets.set(id, target);
    socket.data.target = target;
    clearTimeout(socket.data.registrationTimer);
    socket.sendText('{"type":"registered"}');
  }

  private update(target: ITargetConnection, message: Record<string, unknown>): void {
    if (!isIdentifier(message.contextId)) {
      target.socket.close(1008, "Invalid target context");
      return;
    }

    if (target.descriptor.contextId !== message.contextId) {
      target.revision = ++this.nextRevision;
      this.failPending(target);
    }

    const { id, kind } = target.descriptor;
    const label = parseLabel(message.label);
    target.descriptor = { id, kind, contextId: message.contextId, ...(label === undefined ? {} : { label }) };
    target.socket.sendText('{"type":"context_updated"}');
  }

  private reply(target: ITargetConnection, message: Record<string, unknown>): void {
    if (!isIdentifier(message.id)) return;
    const pending = target.pending.get(message.id);
    if (pending === undefined) return;
    if (
      isRecord(message.error) &&
      typeof message.error.code === "string" &&
      typeof message.error.message === "string"
    ) {
      pending.finish({ error: { code: message.error.code, message: message.error.message } });
      return;
    }
    if (Object.hasOwn(message, "result")) {
      pending.finish({ result: message.result });
      return;
    }
    pending.finish(targetError("invalid_reply", "The game sent an invalid response."));
  }

  private drop(socket: ServerWebSocket<ITargetSocketData>): void {
    this.sockets.delete(socket);
    clearTimeout(socket.data.registrationTimer);
    const target = socket.data.target;
    if (target === undefined) return;
    this.targets.delete(target.descriptor.id);
    this.failPending(target);
  }

  private failPending(target: ITargetConnection): void {
    for (const pending of target.pending.values()) pending.finish(this.disconnected());
  }

  private disconnected(): ITargetReply {
    return targetError("stale_target", "The game or its context changed. Discover and attach again.");
  }

  private cancelled(): ITargetReply {
    return targetError("request_cancelled", "The request was cancelled.");
  }
}
