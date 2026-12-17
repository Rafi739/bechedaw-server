import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { OrderRecord } from "./order.model.js";
import type { OrderService } from "./order.service.js";
import { createOrderRouter } from "./order.routes.js";
import { createSellerOrderRouter } from "./seller-order.routes.js";

function createSession(
  userId: string,
  role: AuthSession["user"]["role"],
): AuthSession {
  const now = new Date();
  return {
    session: {
      id: "verified-session",
      createdAt: now,
      updatedAt: now,
      userId,
      expiresAt: new Date(now.getTime() + 60_000),
      token: "verified-session-token",
    },
    user: {
      id: userId,
      createdAt: now,
      updatedAt: now,
      name: "Test User",
      email: "test@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeOrder(): OrderRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    buyerId: "buyer-id",
    sellerId: "seller-id",
    listingId: new ObjectId(),
    listingSnapshot: {
      title: "Used camera",
      price: 250,
      image: "https://images.example.test/camera.jpg",
    },
    quantity: 1,
    totalAmount: 250,
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };
}

function makeService(
  overrides: Partial<OrderService> = {},
): OrderService {
  const order = makeOrder();
  return {
    async create() {
      return order;
    },
    async listMine() {
      return {
        items: [order],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async getById() {
      return order;
    },
    async listSeller() {
      return {
        items: [order],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async confirm() {
      return order;
    },
    async reject() {
      return order;
    },
    async cancel() {
      return order;
    },
    async deliver() {
      return order;
    },
    ...overrides,
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function withOrderServer(
  session: AuthSession | null,
  service: OrderService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  const authenticate = createRequireAuth(async () => session);
  app.use(
    "/api/orders",
    createOrderRouter(async () => service, authenticate),
  );
  app.use(
    "/api/seller/orders",
    createSellerOrderRouter(async () => service, authenticate),
  );
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await closeServer(server);
  }
}

test("buyer order routes require authentication and buyer role", async () => {
  const orderId = new ObjectId().toHexString();
  let serviceCalls = 0;
  const service = makeService({
    async create() {
      serviceCalls += 1;
      return makeOrder();
    },
    async listMine() {
      serviceCalls += 1;
      return {
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
        totalPages: 0,
      };
    },
  });
  const requests: Array<{ method: string; path: string; body?: unknown }> = [
    { method: "POST", path: "/api/orders", body: { listingId: orderId } },
    { method: "GET", path: "/api/orders/my" },
    { method: "PATCH", path: `/api/orders/${orderId}/cancel`, body: {} },
  ];

  await withOrderServer(null, service, async (baseUrl) => {
    for (const request of requests) {
      const options: RequestInit = { method: request.method };
      if (request.body !== undefined) {
        options.headers = { "content-type": "application/json" };
        options.body = JSON.stringify(request.body);
      }
      const response = await fetch(`${baseUrl}${request.path}`, options);
      assert.equal(response.status, 401);
    }
  });

  await withOrderServer(createSession("seller-id", "seller"), service, async (baseUrl) => {
    for (const request of requests) {
      const options: RequestInit = { method: request.method };
      if (request.body !== undefined) {
        options.headers = { "content-type": "application/json" };
        options.body = JSON.stringify(request.body);
      }
      const response = await fetch(`${baseUrl}${request.path}`, options);
      assert.equal(response.status, 403);
    }
  });
  assert.equal(serviceCalls, 0);
});

test("seller order routes require a verified seller session", async () => {
  const orderId = new ObjectId().toHexString();
  const service = makeService();
  const requests: Array<{ method: string; path: string }> = [
    { method: "GET", path: "/api/seller/orders" },
    { method: "PATCH", path: `/api/seller/orders/${orderId}/confirm` },
    { method: "PATCH", path: `/api/seller/orders/${orderId}/reject` },
    { method: "PATCH", path: `/api/seller/orders/${orderId}/deliver` },
  ];

  await withOrderServer(null, service, async (baseUrl) => {
    for (const request of requests) {
      const response = await fetch(`${baseUrl}${request.path}`, {
        method: request.method,
      });
      assert.equal(response.status, 401);
    }
  });

  await withOrderServer(createSession("buyer-id", "buyer"), service, async (baseUrl) => {
    for (const request of requests) {
      const response = await fetch(`${baseUrl}${request.path}`, {
        method: request.method,
      });
      assert.equal(response.status, 403);
    }
  });

  await withOrderServer(createSession("seller-id", "seller"), service, async (baseUrl) => {
    const responses = await Promise.all(
      requests.map((request) =>
        fetch(`${baseUrl}${request.path}`, { method: request.method }),
      ),
    );
    assert.deepEqual(
      responses.map((response) => response.status),
      [200, 200, 200, 200],
    );
  });
});

test("order detail is authenticated and errors do not expose internal messages", async () => {
  const service = makeService({
    async getById() {
      throw new Error("sensitive internal database details");
    },
  });
  const orderId = new ObjectId().toHexString();

  await withOrderServer(null, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/orders/${orderId}`);
    assert.equal(response.status, 401);
  });

  await withOrderServer(createSession("buyer-id", "buyer"), service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/orders/${orderId}`);
    assert.equal(response.status, 500);
    const responseText = await response.text();
    assert.equal(responseText.includes("sensitive internal"), false);
    assert.equal(responseText.includes("Internal server error"), true);
  });
});
