import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import { HttpError } from "../../utils/http-error.js";
import type { SellerApplicationRecord } from "./seller-application.model.js";
import {
  createSellerApplicationAdminRouter,
  createSellerApplicationRouter,
} from "./seller-application.routes.js";
import type { SellerApplicationService } from "./seller-application.service.js";

const validSubmission = {
  fullName: "Ayesha Rahman",
  phone: "+880 1712-345678",
  address: "12 Example Road, Dhaka",
  reason: "I want to offer quality products to customers in my community.",
};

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

function makeApplication(
  overrides: Partial<SellerApplicationRecord> = {},
): SellerApplicationRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    userId: "buyer-user",
    ...validSubmission,
    status: "pending",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(
  overrides: Partial<SellerApplicationService> = {},
): SellerApplicationService {
  const application = makeApplication();
  return {
    async submit() {
      return application._id;
    },
    async mine() {
      return [application];
    },
    async list(_input) {
      return {
        items: [application],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async getById() {
      return application;
    },
    async approve() {
      return { ...application, status: "approved" };
    },
    async reject() {
      return { ...application, status: "rejected" };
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

async function withApplicationServer(
  session: AuthSession | null,
  service: SellerApplicationService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  const authenticate = createRequireAuth(async () => session);
  app.use(
    "/api/seller-applications",
    createSellerApplicationRouter(async () => service, authenticate),
  );
  app.use(
    "/api/admin/seller-applications",
    createSellerApplicationAdminRouter(async () => service, authenticate),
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

test("buyers submit applications and authenticated applicants can view their own status", async () => {
  const buyer = createSession("buyer-user", "buyer");
  let receivedApplicant: AuthSession | null | undefined;
  let receivedSubmission: unknown;
  const service = makeService({
    async submit(applicant, input) {
      receivedApplicant = applicant;
      receivedSubmission = input;
      return new ObjectId();
    },
    async mine(applicant) {
      receivedApplicant = applicant;
      return [
        makeApplication({
          userId: applicant?.user.id ?? "missing-session-user",
          status: "rejected",
        }),
      ];
    },
  });

  await withApplicationServer(buyer, service, async (baseUrl) => {
    const submitResponse = await fetch(`${baseUrl}/api/seller-applications`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validSubmission),
    });
    assert.equal(submitResponse.status, 201);
    assert.equal(receivedApplicant, buyer);
    assert.deepEqual(receivedSubmission, validSubmission);

    const mineResponse = await fetch(
      `${baseUrl}/api/seller-applications/mine`,
    );
    assert.equal(mineResponse.status, 200);
    const body = (await mineResponse.json()) as {
      items: Array<{ userId: string; status: string }>;
    };
    assert.equal(body.items[0]?.userId, buyer.user.id);
    assert.equal(body.items[0]?.status, "rejected");
    assert.equal(receivedApplicant, buyer);
  });
});

test("guests cannot read applications and sellers cannot submit new applications", async () => {
  let serviceCalls = 0;
  const service = makeService({
    async submit() {
      serviceCalls += 1;
      return new ObjectId();
    },
    async mine() {
      serviceCalls += 1;
      return [];
    },
  });

  await withApplicationServer(null, service, async (baseUrl) => {
    const mineResponse = await fetch(
      `${baseUrl}/api/seller-applications/mine`,
    );
    assert.equal(mineResponse.status, 401);
    const submitResponse = await fetch(`${baseUrl}/api/seller-applications`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validSubmission),
    });
    assert.equal(submitResponse.status, 401);
  });

  await withApplicationServer(
    createSession("seller-user", "seller"),
    service,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/seller-applications`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSubmission),
      });
      assert.equal(response.status, 403);
    },
  );
  assert.equal(serviceCalls, 0);
});

test("non-admins cannot list, inspect, approve, or reject applications", async () => {
  const id = new ObjectId().toHexString();
  let adminCalls = 0;
  const service = makeService({
    async list() {
      adminCalls += 1;
      return {
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
        totalPages: 0,
      };
    },
    async getById() {
      adminCalls += 1;
      return makeApplication();
    },
    async approve() {
      adminCalls += 1;
      return makeApplication();
    },
    async reject() {
      adminCalls += 1;
      return makeApplication();
    },
  });
  const requests: Array<{ method: string; path: string; body?: unknown }> = [
    { method: "GET", path: "/api/admin/seller-applications" },
    { method: "GET", path: `/api/admin/seller-applications/${id}` },
    { method: "PATCH", path: `/api/admin/seller-applications/${id}/approve`, body: {} },
    {
      method: "PATCH",
      path: `/api/admin/seller-applications/${id}/reject`,
      body: {
        rejectionReason:
          "The application does not include enough sourcing information.",
      },
    },
  ];

  for (const [session, expectedStatus] of [
    [null, 401],
    [createSession("buyer-user", "buyer"), 403],
    [createSession("seller-user", "seller"), 403],
  ] as const) {
    await withApplicationServer(session, service, async (baseUrl) => {
      for (const request of requests) {
        const options: RequestInit = { method: request.method };
        if (request.body !== undefined) {
          options.headers = { "content-type": "application/json" };
          options.body = JSON.stringify(request.body);
        }
        const response = await fetch(`${baseUrl}${request.path}`, options);
        assert.equal(response.status, expectedStatus);
        await response.text();
      }
    });
  }
  assert.equal(adminCalls, 0);
});

test("admin application routes pass verified identity, validate decisions, and return safe errors", async () => {
  const admin = createSession("admin-user", "admin");
  const application = makeApplication();
  let listedQuery: unknown;
  let reviewedId: unknown;
  let rejectionInput: unknown;
  const service = makeService({
    async list(input) {
      listedQuery = input;
      return {
        items: [application],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async approve(input, reviewer) {
      reviewedId = input;
      assert.equal(reviewer, admin);
      return { ...application, status: "approved" };
    },
    async reject(input, reviewer) {
      rejectionInput = input;
      assert.equal(reviewer, admin);
      return { ...application, status: "rejected" };
    },
  });

  await withApplicationServer(admin, service, async (baseUrl) => {
    const listResponse = await fetch(
      `${baseUrl}/api/admin/seller-applications?page=2&status=approved`,
    );
    assert.equal(listResponse.status, 200);
    const parsedQuery = listedQuery as Record<string, unknown>;
    assert.equal(parsedQuery.page, "2");
    assert.equal(parsedQuery.status, "approved");

    const approvalResponse = await fetch(
      `${baseUrl}/api/admin/seller-applications/${application._id.toHexString()}/approve`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      },
    );
    assert.equal(approvalResponse.status, 400);

    const validApproval = await fetch(
      `${baseUrl}/api/admin/seller-applications/${application._id.toHexString()}/approve`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(validApproval.status, 200);
    assert.deepEqual(reviewedId, {
      applicationId: application._id.toHexString(),
    });

    const rejectionResponse = await fetch(
      `${baseUrl}/api/admin/seller-applications/${application._id.toHexString()}/reject`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rejectionReason:
            "The application does not include enough sourcing information.",
        }),
      },
    );
    assert.equal(rejectionResponse.status, 200);
    assert.deepEqual(rejectionInput, {
      applicationId: application._id.toHexString(),
      rejectionReason:
        "The application does not include enough sourcing information.",
    });
  });

  const duplicateService = makeService({
    async submit() {
      throw new HttpError(409, "A pending seller application already exists");
    },
  });
  await withApplicationServer(
    createSession("buyer-user", "buyer"),
    duplicateService,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/seller-applications`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSubmission),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), {
        error: { message: "A pending seller application already exists" },
      });
    },
  );

  const brokenService = makeService({
    async getById() {
      throw new Error("database credentials leaked");
    },
  });
  await withApplicationServer(admin, brokenService, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/admin/seller-applications/${application._id.toHexString()}`,
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: { message: "Internal server error" },
    });
  });
});
