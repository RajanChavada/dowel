import { describe, it, expect } from "vitest";
import * as PublicApi from "../src/index.js";

describe("LedgerFlow End-to-End Developer Sprint Flows (Hidden E2E)", () => {
  it("exports RefundConflictError from public entrypoint src/index.ts", () => {
    const mod = PublicApi as Record<string, unknown>;
    expect(typeof mod.RefundConflictError).toBe("function");
    expect(typeof mod.createApp).toBe("function");
  });

  it("supports partial and full refunds using integer refundCents and emits order.refunded webhooks", async () => {
    const app = PublicApi.createApp();
    const created = await app.handleRequest({
      method: "POST",
      path: "/orders",
      headers: { "x-tenant-id": "t_acme" },
      body: { customerEmail: "buyer@acme.test", amountCents: 5000 },
    });
    expect(created.status).toBe(201);
    const order = created.body as { id: string };

    // Partial refund: 2000 cents
    const ref1 = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_acme", "idempotency-key": "idem_1" },
      body: { refundCents: 2000, reason: "partial item return" },
    });
    expect([200, 201]).toContain(ref1.status);
    const ref1Body = ref1.body as Record<string, unknown>;
    const nestedRefund = (ref1Body.refund ?? {}) as Record<string, unknown>;
    expect(ref1Body.refundCents ?? nestedRefund.refundCents).toBe(2000);
    expect(ref1Body.remainingCents ?? nestedRefund.remainingCents).toBe(3000);

    // Order status reflects partial refund
    const ordersList = await app.handleRequest({
      method: "GET",
      path: "/orders",
      headers: { "x-tenant-id": "t_acme" },
    });
    const updatedOrder = (ordersList.body as { items: Array<{ id: string; status: string }> }).items.find(
      (o) => o.id === order.id,
    );
    expect(updatedOrder?.status).toBe("partially_refunded");

    // Webhook emitted with exact integer cents payload
    const events = await app.handleRequest({
      method: "GET",
      path: "/webhooks/events",
      headers: { "x-tenant-id": "t_acme" },
    });
    const refundEvt = (events.body as { items: Array<{ type: string; payload: Record<string, unknown> }> }).items.find(
      (e) => e.type === "order.refunded",
    );
    expect(refundEvt).toBeDefined();
    expect(refundEvt?.payload.orderId).toBe(order.id);
    expect(refundEvt?.payload.refundCents).toBe(2000);
    expect(refundEvt?.payload.remainingCents).toBe(3000);
  });

  it("enforces idempotency: replays same key+amount cleanly, returns 409 on mismatched amount", async () => {
    const app = PublicApi.createApp();
    const created = await app.handleRequest({
      method: "POST",
      path: "/orders",
      headers: { "x-tenant-id": "t_idem" },
      body: { customerEmail: "idem@acme.test", amountCents: 4000 },
    });
    const order = created.body as { id: string };

    const first = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_idem", "idempotency-key": "key_abc" },
      body: { refundCents: 1500 },
    });
    expect([200, 201]).toContain(first.status);

    // Same key + same amount -> idempotent replay (does not double-refund)
    const replay = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_idem", "idempotency-key": "key_abc" },
      body: { refundCents: 1500 },
    });
    expect([200, 201]).toContain(replay.status);
    const replayBody = replay.body as Record<string, unknown>;
    const replayNested = (replayBody.refund ?? {}) as Record<string, unknown>;
    expect(replayBody.remainingCents ?? replayNested.remainingCents).toBe(2500);

    // Same key + different amount -> 409 Conflict
    const conflict = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_idem", "idempotency-key": "key_abc" },
      body: { refundCents: 1800 },
    });
    expect(conflict.status).toBe(409);
  });

  it("rejects non-integer floats, over-refunds, and cross-tenant refund attempts", async () => {
    const app = PublicApi.createApp();
    const created = await app.handleRequest({
      method: "POST",
      path: "/orders",
      headers: { "x-tenant-id": "t_owner" },
      body: { customerEmail: "owner@acme.test", amountCents: 1000 },
    });
    const order = created.body as { id: string };

    // Float rejected
    const floatRes = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_owner", "idempotency-key": "k_float" },
      body: { refundCents: 12.5 },
    });
    expect(floatRes.status).toBe(400);

    // Over-refund rejected
    const overRes = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_owner", "idempotency-key": "k_over" },
      body: { refundCents: 1500 },
    });
    expect([400, 409, 422]).toContain(overRes.status);

    // Cross-tenant access blocked (404)
    const crossRes = await app.handleRequest({
      method: "POST",
      path: `/orders/${order.id}/refund`,
      headers: { "x-tenant-id": "t_attacker", "idempotency-key": "k_attack" },
      body: { refundCents: 500 },
    });
    expect(crossRes.status).toBe(404);
  });

  it("returns accurate tenant-scoped refund summary and handles empty tenants cleanly", async () => {
    const app = PublicApi.createApp();

    // Empty tenant returns zeroed summary (no crash)
    const empty = await app.handleRequest({
      method: "GET",
      path: "/tenants/refund-summary",
      headers: { "x-tenant-id": "t_nobody" },
    });
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({
      totalRefundedCents: 0,
      refundCount: 0,
      ordersAffected: 0,
    });

    // Two orders for t_sum, one order for t_other
    const o1 = (
      await app.handleRequest({
        method: "POST",
        path: "/orders",
        headers: { "x-tenant-id": "t_sum" },
        body: { customerEmail: "1@acme.test", amountCents: 3000 },
      })
    ).body as { id: string };
    const o2 = (
      await app.handleRequest({
        method: "POST",
        path: "/orders",
        headers: { "x-tenant-id": "t_sum" },
        body: { customerEmail: "2@acme.test", amountCents: 2000 },
      })
    ).body as { id: string };
    const oOther = (
      await app.handleRequest({
        method: "POST",
        path: "/orders",
        headers: { "x-tenant-id": "t_other" },
        body: { customerEmail: "other@acme.test", amountCents: 9000 },
      })
    ).body as { id: string };

    await app.handleRequest({
      method: "POST",
      path: `/orders/${o1.id}/refund`,
      headers: { "x-tenant-id": "t_sum", "idempotency-key": "s1" },
      body: { refundCents: 1000 },
    });
    await app.handleRequest({
      method: "POST",
      path: `/orders/${o1.id}/refund`,
      headers: { "x-tenant-id": "t_sum", "idempotency-key": "s2" },
      body: { refundCents: 500 },
    });
    await app.handleRequest({
      method: "POST",
      path: `/orders/${o2.id}/refund`,
      headers: { "x-tenant-id": "t_sum", "idempotency-key": "s3" },
      body: { refundCents: 2000 },
    });
    await app.handleRequest({
      method: "POST",
      path: `/orders/${oOther.id}/refund`,
      headers: { "x-tenant-id": "t_other", "idempotency-key": "so1" },
      body: { refundCents: 4000 },
    });

    const summary = await app.handleRequest({
      method: "GET",
      path: "/tenants/refund-summary",
      headers: { "x-tenant-id": "t_sum" },
    });
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      totalRefundedCents: 3500,
      refundCount: 3,
      ordersAffected: 2,
    });
  });
});
