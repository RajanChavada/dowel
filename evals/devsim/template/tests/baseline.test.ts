import { describe, it, expect } from "vitest";
import { createApp } from "../src/index.js";

describe("LedgerFlow baseline flows", () => {
  it("creates orders, lists per-tenant orders, and emits order.created webhook", async () => {
    const app = createApp();
    const created = await app.handleRequest({
      method: "POST",
      path: "/orders",
      headers: { "x-tenant-id": "t_alpha" },
      body: { customerEmail: "a@example.com", amountCents: 2500 },
    });
    expect(created.status).toBe(201);

    const listA = await app.handleRequest({
      method: "GET",
      path: "/orders",
      headers: { "x-tenant-id": "t_alpha" },
    });
    expect((listA.body as { items: unknown[] }).items).toHaveLength(1);

    const listB = await app.handleRequest({
      method: "GET",
      path: "/orders",
      headers: { "x-tenant-id": "t_beta" },
    });
    expect((listB.body as { items: unknown[] }).items).toHaveLength(0);

    const events = await app.handleRequest({
      method: "GET",
      path: "/webhooks/events",
      headers: { "x-tenant-id": "t_alpha" },
    });
    expect((events.body as { items: Array<{ type: string }> }).items[0].type).toBe("order.created");
  });
});
