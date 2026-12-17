import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import type {
  PaymentCallbackKind,
  PaymentService,
} from "./payment.service.js";
import { createPaymentRouter } from "./payment.routes.js";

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
      name: "Buyer Name",
      email: "buyer@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeService(
  overrides: Partial<PaymentService> = {},
): PaymentService {
  return {
    async initialize() {
      return {
        paymentId: new ObjectId(),
        transactionId: "transaction-id",
        redirectUrl: "https://sandbox.sslcommerz.com/checkout",
      };
    },
    async handleCallback() {
      return { status: "succeeded" };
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

async function withPaymentServer(
  session: AuthSession | null,
  service: PaymentService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  const authenticate = createRequireAuth(async () => session);
  app.use(
    "/api/payments",
    createPaymentRouter(async () => service, authenticate),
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

test("payment initialization requires a verified buyer role", async () => {
  let serviceCalls = 0;
  const service = makeService({
    async initialize() {
      serviceCalls += 1;
      return {
        paymentId: new ObjectId(),
        transactionId: "transaction-id",
        redirectUrl: "https://sandbox.sslcommerz.com/checkout",
      };
    },
  });
  const input = {
    orderId: new ObjectId().toHexString(),
    phone: "+8801712345678",
    address: "12 Example Road",
    city: "Dhaka",
    postcode: "1207",
    country: "Bangladesh",
  };

  await withPaymentServer(null, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/payments/initialize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 401);
  });
  await withPaymentServer(createSession("seller-1", "seller"), service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/payments/initialize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 403);
  });
  await withPaymentServer(createSession("buyer-1", "buyer"), service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/payments/initialize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 201);
    const body: unknown = await response.json();
    assert.equal(
      typeof body === "object" &&
        body !== null &&
        "item" in body &&
        typeof body.item === "object" &&
        body.item !== null &&
        "redirectUrl" in body.item,
      true,
    );
  });
  assert.equal(serviceCalls, 1);
});

test("provider callback routes parse form posts without browser authentication", async () => {
  const received: Array<{
    kind: PaymentCallbackKind;
    body: unknown;
  }> = [];
  const service = makeService({
    async handleCallback(kind, body) {
      received.push({ kind, body });
      return { status: "failed" };
    },
  });

  await withPaymentServer(null, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/payments/callbacks/failure`,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          tran_id: "provider-transaction",
          status: "FAILED",
          amount: "250.00",
        }),
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      received: true,
      status: "failed",
    });
  });

  assert.equal(received[0]?.kind, "failure");
  assert.deepEqual(received[0]?.body, {
    tran_id: "provider-transaction",
    status: "FAILED",
    amount: "250.00",
  });
});

test("payment route errors do not expose provider or database details", async () => {
  const service = makeService({
    async handleCallback() {
      throw new Error("private provider response and credentials");
    },
  });

  await withPaymentServer(null, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/payments/callbacks/ipn`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ status: "VALID" }),
    });
    const responseText = await response.text();
    assert.equal(response.status, 500);
    assert.equal(responseText.includes("private provider response"), false);
    assert.equal(responseText.includes("Internal server error"), true);
  });
});
