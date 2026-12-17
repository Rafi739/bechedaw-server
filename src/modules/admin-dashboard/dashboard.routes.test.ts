import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import {
  createDashboardRouter,
} from "./dashboard.routes.js";
import type {
  DashboardAnalyticsService,
  DashboardOverview,
} from "./dashboard.service.js";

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
      email: "private@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeOverview(): DashboardOverview {
  return {
    generatedAt: new Date("2026-12-17T12:00:00.000Z"),
    users: { total: 4, buyers: 2, sellers: 1, admins: 1 },
    sellerApplications: { pending: 1 },
    listings: {
      total: 3,
      pendingModeration: 1,
      draft: 1,
      active: 1,
      rejected: 0,
      sold: 1,
      archived: 0,
    },
    orders: {
      total: 2,
      pending: 0,
      confirmed: 1,
      delivered: 1,
      cancelled: 0,
      rejected: 0,
    },
    reviews: { total: 1, averageRating: 5 },
    payments: {
      total: 2,
      successful: 1,
      pending: 1,
      successfulAmount: 250,
      currency: "BDT",
    },
    daily: {
      orders: [{ date: "2026-12-17", count: 1 }],
      successfulPayments: [
        { date: "2026-12-17", count: 1, amount: 250 },
      ],
      listings: [{ date: "2026-12-17", count: 1 }],
    },
  };
}

function createService(
  overrides: Partial<DashboardAnalyticsService> = {},
): DashboardAnalyticsService {
  return {
    async getOverview() {
      return makeOverview();
    },
    ...overrides,
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function withDashboardServer(
  session: AuthSession | null,
  service: DashboardAnalyticsService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(
    "/api/admin/dashboard",
    createDashboardRouter(
      async () => service,
      createRequireAuth(async () => session),
    ),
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

test("dashboard endpoint requires a verified admin session", async () => {
  let serviceCalls = 0;
  const service = createService({
    async getOverview() {
      serviceCalls += 1;
      return makeOverview();
    },
  });

  await withDashboardServer(null, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/admin/dashboard/overview`);
    assert.equal(response.status, 401);
  });

  for (const role of ["buyer", "seller"] as const) {
    await withDashboardServer(
      createSession(`${role}-id`, role),
      service,
      async (baseUrl) => {
        const response = await fetch(
          `${baseUrl}/api/admin/dashboard/overview`,
        );
        assert.equal(response.status, 403);
      },
    );
  }
  assert.equal(serviceCalls, 0);
});

test("admins receive dashboard overview without client-controlled filters or private user fields", async () => {
  const admin = createSession("admin-id", "admin");
  let receivedAdmin: AuthSession | null | undefined;
  const overview = makeOverview();
  const service = createService({
    async getOverview(session) {
      receivedAdmin = session;
      return overview;
    },
  });

  await withDashboardServer(admin, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/admin/dashboard/overview?total=999&role=buyer`,
    );
    assert.equal(response.status, 200);
    assert.equal(receivedAdmin, admin);
    const body = await response.text();
    assert.equal(body, JSON.stringify({ overview }));
    assert.equal(body.includes("private@example.test"), false);
    assert.equal(body.includes("token"), false);
  });
});

test("repository failures are handled without exposing database error details", async () => {
  const service = createService({
    async getOverview() {
      throw new Error("private MongoDB connection detail");
    },
  });

  await withDashboardServer(
    createSession("admin-id", "admin"),
    service,
    async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/admin/dashboard/overview`,
      );
      const body = await response.text();
      assert.equal(response.status, 500);
      assert.equal(body.includes("private MongoDB connection detail"), false);
      assert.equal(body.includes("Internal server error"), true);
    },
  );
});
