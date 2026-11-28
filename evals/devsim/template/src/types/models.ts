export interface Order {
  id: string;
  tenantId: string;
  customerEmail: string;
  amountCents: number;
  status: "paid" | "partially_refunded" | "refunded";
  createdAt: string;
}

export interface WebhookEvent {
  id: string;
  tenantId: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export class LedgerError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class NotFoundError extends LedgerError {
  constructor(message: string) {
    super("NOT_FOUND", message, 404);
    this.name = "NotFoundError";
  }
}
