import crypto from "node:crypto";
import { WebhookEvent } from "../types/models.js";
import { LedgerStore } from "../db/store.js";

export class WebhookService {
  constructor(private readonly store: LedgerStore) {}

  emit(tenantId: string, type: string, payload: Record<string, unknown>): WebhookEvent {
    const event: WebhookEvent = {
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      type,
      payload,
      createdAt: new Date().toISOString(),
    };
    return this.store.recordEvent(event);
  }

  listEvents(tenantId: string): WebhookEvent[] {
    return this.store.listEvents(tenantId);
  }
}
