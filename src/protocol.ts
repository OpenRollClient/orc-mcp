export enum ETargetKind {
  Steam = "steam",
  Browser = "browser",
}

export enum ETargetMethod {
  Status = "status",
  Commands = "commands",
  Execute = "execute",
  ProposalStatus = "proposal_status",
}

export interface ITargetDescriptor {
  readonly id: string;
  readonly kind: ETargetKind;
  readonly contextId: string;
  readonly label?: string;
}

export interface ITargetError {
  readonly code: string;
  readonly message: string;
}

export interface ITargetReply {
  readonly result?: unknown;
  readonly error?: ITargetError;
}

export interface ITargetRequest {
  readonly type: "request";
  readonly id: string;
  readonly contextId: string;
  readonly method: ETargetMethod;
  readonly params: Readonly<Record<string, unknown>>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[\w.-]{1,128}$/.test(value);
}

export function isTargetKind(value: unknown): value is ETargetKind {
  return value === ETargetKind.Steam || value === ETargetKind.Browser;
}

export function parseLabel(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 120 || value.trim() === "") return undefined;
  return value.trim();
}

export function targetError(code: string, message: string): ITargetReply {
  return { error: { code, message } };
}
