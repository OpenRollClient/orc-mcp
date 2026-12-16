import { ETargetKind, requireRecord, requireString } from "./client";

const ACK_TIMEOUT_MS = 3_000;

interface ITargetRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

export class SocketTargetFixture {
  private rollCount = 0;
  private pendingProposal = "";
  private appliedProposal = "";
  private readonly socket: WebSocket;

  constructor(
    port: number,
    readonly kind: ETargetKind,
    readonly id: string,
    private contextId: string,
  ) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/target`);
    this.socket.addEventListener("message", (event) => {
      const message = requireRecord(
        JSON.parse(requireString(event.data, "Target wire message")),
        "Target wire message",
      );
      if (message.type !== "request") return;
      this.reply({
        id: requireString(message.id, "Target request ID"),
        method: requireString(message.method, "Target method"),
        params: requireRecord(message.params, "Target params"),
      });
    });
  }

  async register(token: string): Promise<void> {
    await this.awaitSocketEvent("open");
    const acknowledgement = this.awaitAcknowledgement("registered");
    this.send({ type: "register", token, kind: this.kind, id: this.id, contextId: this.contextId });
    await acknowledgement;
  }

  async changeContext(contextId: string): Promise<void> {
    this.pendingProposal = "";
    this.appliedProposal = "";
    this.rollCount = 0;
    this.contextId = contextId;
    const acknowledgement = this.awaitAcknowledgement("context_updated");
    this.send({ type: "context", contextId });
    await acknowledgement;
  }

  applyPending(): void {
    if (!this.pendingProposal) throw new Error("Fixture target has no pending proposal");
    this.appliedProposal = this.pendingProposal;
    this.pendingProposal = "";
    this.rollCount++;
  }

  close(): void {
    this.socket.close();
  }

  private reply(request: ITargetRequest): void {
    if (request.method === "status") {
      this.send({ type: "response", id: request.id, result: { contextId: this.contextId, rollCount: this.rollCount } });
    } else if (request.method === "execute" && request.params.command === "/roll 1d20") {
      this.pendingProposal = `${this.contextId}-roll`;
      this.send({ type: "response", id: request.id, result: { proposalId: this.pendingProposal, status: "pending" } });
    } else if (request.method === "proposal_status" && request.params.proposalId === this.appliedProposal) {
      this.send({ type: "response", id: request.id, result: { proposalId: this.appliedProposal, status: "applied" } });
    } else {
      this.send({
        type: "response",
        id: request.id,
        error: { code: "fixture-denied", message: "Unexpected target request" },
      });
    }
  }

  private send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  private awaitAcknowledgement(type: string): Promise<void> {
    return this.awaitSocketEvent("message", type);
  }

  private awaitSocketEvent(eventType: string, messageType = ""): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = AbortSignal.timeout(ACK_TIMEOUT_MS);
      const listener = (event: Event) => {
        if (messageType) {
          if (!(event instanceof MessageEvent)) return;
          const message = requireRecord(
            JSON.parse(requireString(event.data, "Target acknowledgement")),
            "Target acknowledgement",
          );
          if (message.type !== messageType) return;
        }
        timeout.removeEventListener("abort", onTimeout);
        this.socket.removeEventListener(eventType, listener);
        resolve();
      };
      const onTimeout = () => reject(new Error(`Timed out waiting for target ${messageType || eventType}`));
      timeout.addEventListener("abort", onTimeout, { once: true });
      this.socket.addEventListener(eventType, listener, { signal: timeout });
    });
  }
}
