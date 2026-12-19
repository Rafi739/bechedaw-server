import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { ListingRecord } from "./listing.model.js";
import type { ListingService } from "./listing.service.js";
import { createListingModerationRouter } from "./listing.moderation.routes.js";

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

function makeListing(): ListingRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    sellerId: "listing-seller-id",
    title: "Used camera",
    slug: "used-camera",
    description: "A camera in good condition.",
    categoryId: new ObjectId("64b64c2f0f7a4f2c8a9b1234"),
    price: 250,
    condition: "good",
    images: ["https://images.example.test/camera.jpg"],
    location: "Dhaka",
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };
}

function makeService(
  overrides: Partial<ListingService> = {},
): ListingService {
  const listing = makeListing();
  return {
    async listPublic() {
      return {
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
        totalPages: 0,
      };
    },
    async listMine() {
      return {
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
        totalPages: 0,
      };
    },
    async getPublicById() {
      return listing;
    },
    async getMineById() {
      return undefined as never;
    },
    async listModerationQueue() {
      return {
        items: [listing],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async getModerationDetail() {
      return listing;
    },
    async approveModeration() {
      return listing;
    },
    async rejectModeration() {
      return listing;
    },
    async create() {
      return listing;
    },
    async update() {
      return listing;
    },
    async delete() {},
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

async function withModerationServer(
  session: AuthSession | null,
  service: ListingService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/listings/moderation",
    createListingModerationRouter(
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

test("guests, buyers, and sellers cannot use any moderation endpoint", async () => {
  const id = new ObjectId().toHexString();
  let serviceCalls = 0;
  const service = makeService({
    async getMineById() {
      return undefined as never;
    },
    async listModerationQueue() {
      serviceCalls += 1;
      return {
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
        totalPages: 0,
      };
    },
    async getModerationDetail() {
      serviceCalls += 1;
      return makeListing();
    },
    async approveModeration() {
      serviceCalls += 1;
      return makeListing();
    },
    async rejectModeration() {
      serviceCalls += 1;
      return makeListing();
    },
  });
  const requests: Array<{
    method: string;
    path: string;
    body?: unknown;
  }> = [
    { method: "GET", path: "/api/admin/listings/moderation" },
    { method: "GET", path: `/api/admin/listings/moderation/${id}` },
    {
      method: "PATCH",
      path: `/api/admin/listings/moderation/${id}/approve`,
      body: {},
    },
    {
      method: "PATCH",
      path: `/api/admin/listings/moderation/${id}/reject`,
      body: {
        rejectionReason:
          "The listing does not provide enough information about the item.",
      },
    },
  ];

  for (const [session, expectedStatus] of [
    [null, 401],
    [createSession("buyer-user-id", "buyer"), 403],
    [createSession("seller-user-id", "seller"), 403],
  ] as const) {
    await withModerationServer(session, service, async (baseUrl) => {
      for (const request of requests) {
        const requestOptions: RequestInit = { method: request.method };
        if (request.body !== undefined) {
          requestOptions.headers = { "content-type": "application/json" };
          requestOptions.body = JSON.stringify(request.body);
        }
        const response = await fetch(
          `${baseUrl}${request.path}`,
          requestOptions,
        );

        assert.equal(response.status, expectedStatus);
        await response.text();
      }
    });
  }

  assert.equal(serviceCalls, 0);
});

test("admin moderation routes pass the verified session and return queue/detail data", async () => {
  const admin = createSession("verified-admin-id", "admin");
  const listing = makeListing();
  let receivedAdminId: string | undefined;
  let approvalBody: unknown;
  const service = makeService({
    async listModerationQueue(_query, session) {
      receivedAdminId = session?.user.id;
      return {
        items: [listing],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async getModerationDetail(_id, session) {
      receivedAdminId = session?.user.id;
      return listing;
    },
    async approveModeration(_id, body, session) {
      receivedAdminId = session?.user.id;
      approvalBody = body;
      return listing;
    },
  });

  await withModerationServer(admin, service, async (baseUrl) => {
    const queueResponse = await fetch(
      `${baseUrl}/api/admin/listings/moderation`,
    );
    assert.equal(queueResponse.status, 200);
    await queueResponse.text();
    assert.equal(receivedAdminId, admin.user.id);

    const detailResponse = await fetch(
      `${baseUrl}/api/admin/listings/moderation/${listing._id.toHexString()}`,
    );
    assert.equal(detailResponse.status, 200);
    await detailResponse.text();
    assert.equal(receivedAdminId, admin.user.id);

    const approvalResponse = await fetch(
      `${baseUrl}/api/admin/listings/moderation/${listing._id.toHexString()}/approve`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(approvalResponse.status, 200);
    await approvalResponse.text();
    assert.equal(receivedAdminId, admin.user.id);
    assert.deepEqual(approvalBody, {});
  });
});
