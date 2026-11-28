import crypto from "node:crypto";
import { LedgerError, Order } from "../types/models.js";
import { LedgerStore } from "../db/store.js";

export class OrderService {
  constructor(private readonly store: LedgerStore) {}

  createOrder(input: { tenantId: string; customerEmail: string; amountCents: number }): Order {
    if (!input.tenantId.trim()) {
      throw new LedgerError("INVALID_TENANT", "tenantId is required", 400);
    }
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
      throw new LedgerError("INVALID_AMOUNT", "amountCents must be a positive integer", 400);
    }
    const order: Order = {
      id: `ord_${crypto.randomUUID().slice(0, 8)}`,
      tenantId: input.tenantId,
      customerEmail: input.customerEmail,
      amountCents: input.amountCents,
      status: "paid",
      createdAt: new Date().toISOString(),
    };
    return this.store.saveOrder(order);
  }

  listOrders(tenantId: string): Order[] {
    return this.store.listOrders(tenantId);
  }
}
