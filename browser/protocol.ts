export const ORC_ORIGIN = "https://openrollclient.com";
declare const __ORC_BROWSER_DEV_ORIGIN__: string | undefined;

export const BROKER_TARGET = "ws://127.0.0.1:23176/target";
export const CHANNEL = "orc-mcp-browser-v1";
export const CONTENT_PORT = "orc-mcp-browser-tab-v1";

export enum EBrowserMessage {
  Register = "register",
  Context = "context",
  Request = "request",
  Response = "response",
  Disconnect = "disconnect",
  Registered = "registered",
  Connected = "connected",
  Disconnected = "disconnected",
  Ping = "ping",
  Probe = "probe",
  Ready = "ready",
  Connect = "connect",
  Pair = "pair",
  PairDocument = "pair-document",
  Status = "status",
}

export enum EBrowserStatus {
  Unpaired = "unpaired",
  Waiting = "waiting",
  Connected = "connected",
  Failed = "failed",
}

export interface IBrowserRegistration {
  type: EBrowserMessage.Register;
  id: string;
  contextId: string;
  label?: string;
}

export interface IBrowserContext {
  type: EBrowserMessage.Context;
  contextId: string;
  label?: string;
}

export enum ETargetMethod {
  Status = "status",
  Commands = "commands",
  Execute = "execute",
  ProposalStatus = "proposal_status",
}

export interface IBrowserRequest {
  type: EBrowserMessage.Request;
  id: string;
  contextId: string;
  method: ETargetMethod;
  params: unknown;
}

interface IBrowserResponseError {
  code: string;
  message: string;
}

export interface IBrowserResponse {
  type: EBrowserMessage.Response;
  id: string;
  result?: unknown;
  error?: IBrowserResponseError;
}

export function isOrcOrigin(origin: string): boolean {
  return (
    origin === ORC_ORIGIN || (typeof __ORC_BROWSER_DEV_ORIGIN__ === "string" && origin === __ORC_BROWSER_DEV_ORIGIN__)
  );
}

export function isOrcPage(url: unknown): boolean {
  if (typeof url !== "string") return false;
  try {
    const candidate = new URL(url);
    return !candidate.username && !candidate.password && isOrcOrigin(candidate.origin);
  } catch {
    return false;
  }
}

export function isMessage(value: unknown, type: EBrowserMessage): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && "type" in value && value.type === type;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[\w.-]+$/.test(value);
}

export function isBrowserRegistration(value: unknown): value is IBrowserRegistration {
  return (
    isMessage(value, EBrowserMessage.Register) &&
    isIdentifier(value.id) &&
    isIdentifier(value.contextId) &&
    isPermittedLabel(value.label)
  );
}

export function isBrowserContext(value: unknown): value is IBrowserContext {
  return isMessage(value, EBrowserMessage.Context) && isIdentifier(value.contextId) && isPermittedLabel(value.label);
}

function isPermittedLabel(value: unknown): boolean {
  return value === undefined || (typeof value === "string" && value.length <= 120);
}

export function isBrowserRequest(value: unknown): value is IBrowserRequest {
  if (!isMessage(value, EBrowserMessage.Request) || !isIdentifier(value.id) || !isIdentifier(value.contextId))
    return false;
  const { method } = value;
  return (
    method === ETargetMethod.Status ||
    method === ETargetMethod.Commands ||
    method === ETargetMethod.Execute ||
    method === ETargetMethod.ProposalStatus
  );
}

export function isBrowserResponse(value: unknown): value is IBrowserResponse {
  if (!isMessage(value, EBrowserMessage.Response) || !isIdentifier(value.id)) return false;
  if ("result" in value) return !("error" in value);
  const error = value.error;
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  );
}
