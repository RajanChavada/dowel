import http from "node:http";
import { LedgerError } from "../types/models.js";
import { LedgerStore } from "../db/store.js";
import { OrderService } from "../services/orders.js";
import { WebhookService } from "../services/webhooks.js";

export interface LedgerApp {
  store: LedgerStore;
  orders: OrderService;
  webhooks: WebhookService;
  handleRequest(req: {
    method: string;
    path: string;
    headers?: Record<string, string | undefined>;
    body?: unknown;
  }): Promise<{ status: number; body: unknown }>;
  createServer(): http.Server;
}

export function createApp(): LedgerApp {
  const store = new LedgerStore();
  const orders = new OrderService(store);
  const webhooks = new WebhookService(store);

  async function handleRequest(req: {
    method: string;
    path: string;
    headers?: Record<string, string | undefined>;
    body?: unknown;
  }): Promise<{ status: number; body: unknown }> {
    const tenantId = req.headers?.["x-tenant-id"] ?? "";
    try {
      if (req.method === "POST" && req.path === "/orders") {
        const b = (req.body ?? {}) as { customerEmail?: string; amountCents?: number };
        const created = orders.createOrder({
          tenantId,
          customerEmail: String(b.customerEmail ?? ""),
          amountCents: Number(b.amountCents),
        });
        webhooks.emit(tenantId, "order.created", { orderId: created.id, amountCents: created.amountCents });
        return { status: 201, body: created };
      }

      if (req.method === "GET" && req.path === "/orders") {
        return { status: 200, body: { items: orders.listOrders(tenantId) } };
      }

      if (req.method === "GET" && req.path === "/webhooks/events") {
        return { status: 200, body: { items: webhooks.listEvents(tenantId) } };
      }

      return { status: 404, body: { error: "ROUTE_NOT_FOUND" } };
    } catch (err) {
      if (err instanceof LedgerError) {
        return { status: err.httpStatus, body: { error: err.code, message: err.message } };
      }
      return { status: 500, body: { error: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) } };
    }
  }

  function createServer(): http.Server {
    return http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", async () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed: unknown;
        try {
          parsed = raw ? JSON.parse(raw) : undefined;
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "INVALID_JSON" }));
          return;
        }
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
        }
        const out = await handleRequest({
          method: req.method ?? "GET",
          path: (req.url ?? "/").split("?")[0],
          headers,
          body: parsed,
        });
        res.writeHead(out.status, { "content-type": "application/json" });
        res.end(JSON.stringify(out.body));
      });
    });
  }

  return { store, orders, webhooks, handleRequest, createServer };
}
