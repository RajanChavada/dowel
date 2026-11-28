import { Order, WebhookEvent } from "../types/models.js";

export class LedgerStore {
  private readonly orders = new Map<string, Order>();
  private readonly events: WebhookEvent[] = [];

  saveOrder(order: Order): Order {
    this.orders.set(`${order.tenantId}:${order.id}`, { ...order });
    return { ...order };
  }

  getOrder(tenantId: string, orderId: string): Order | undefined {
    const found = this.orders.get(`${tenantId}:${orderId}`);
    return found ? { ...found } : undefined;
  }

  listOrders(tenantId: string): Order[] {
    const out: Order[] = [];
    for (const order of this.orders.values()) {
      if (order.tenantId === tenantId) out.push({ ...order });
    }
    return out;
  }

  recordEvent(event: WebhookEvent): WebhookEvent {
    const copy = { ...event, payload: { ...event.payload } };
    this.events.push(copy);
    return copy;
  }

  listEvents(tenantId: string): WebhookEvent[] {
    return this.events.filter((e) => e.tenantId === tenantId).map((e) => ({ ...e, payload: { ...e.payload } }));
  }
}
