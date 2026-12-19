import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { HttpError } from "../../utils/http-error.js";
import {
  createRequireAuth,
} from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { ListingRecord } from "./listing.model.js";
import type { ListingService } from "./listing.service.js";
import { createListingRouter } from "./listing.routes.js";

const validListing = {
  title: "Used camera",
  slug: "used-camera",
  description: "A camera in good condition.",
  categoryId: "64b64c2f0f7a4f2c8a9b1234",
  price: 250,
  condition: "good",
  images: ["https://images.example.test/camera.jpg"],
  location: "Dhaka",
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

function makeListing(overrides: Partial<ListingRecord> = {}): ListingRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    sellerId: "verified-seller-id",
    title: "Used camera",
    slug: "used-camera",
    description: "A camera in good condition.",
    categoryId: new ObjectId("64b64c2f0f7a4f2c8a9b1234"),
    price: 250,
    condition: "good",
    images: ["https://images.example.test/camera.jpg"],
    location: "Dhaka",
    status: "active",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(
  overrides: Partial<ListingService> = {},
): ListingService {
  const listing = makeListing();
  return {
    async listPublic() {
      return {
        items: [listing],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async listMine() {
      return {
        items: [listing],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
    },
    async getPublicById() {
      return listing;
    },
    async getMineById() {
      return listing;
    },
    async listModerationQueue() {
      return {
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
        totalPages: 0,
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

async function withListingServer(
  session: AuthSession | null,
  service: ListingService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/listings",
    createListingRouter(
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

test("public listing route returns results with consistent pagination metadata", async () => {
  const listing = makeListing();
  let actualQuery: unknown;
  const service = makeService({
    async listPublic(query) {
      actualQuery = query;
      return {
        items: [listing],
        page: 2,
        pageSize: 5,
        totalItems: 11,
        totalPages: 3,
      };
    },
  });

  await withListingServer(null, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/listings?page=2&pageSize=5&sort=newest`,
    );

    assert.equal(response.status, 200);
    const expectedItem: unknown = JSON.parse(JSON.stringify(listing));
    const actualBody: unknown = await response.json();

    assert.deepEqual(actualBody, {
      items: [expectedItem],
      pagination: {
        page: 2,
        pageSize: 5,
        totalItems: 11,
        totalPages: 3,
      },
    });
    assert.equal(
      JSON.stringify(actualQuery),
      JSON.stringify({ page: "2", pageSize: "5", sort: "newest" }),
    );
  });
});

test("guest and buyer cannot create, update, or delete listings", async () => {
  const listingId = new ObjectId().toHexString();
  let serviceCalls = 0;
  const service = makeService({
    async create() {
      serviceCalls += 1;
      return makeListing();
    },
    async update() {
      serviceCalls += 1;
      return makeListing();
    },
    async delete() {
      serviceCalls += 1;
    },
  });
  const requests: Array<{
    method: string;
    path: string;
    body?: unknown;
  }> = [
    { method: "POST", path: "/api/listings", body: validListing },
    {
      method: "PATCH",
      path: `/api/listings/${listingId}`,
      body: { title: "Changed title" },
    },
    { method: "DELETE", path: `/api/listings/${listingId}` },
  ];

  await withListingServer(null, service, async (baseUrl) => {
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

      assert.equal(response.status, 401);
    }
  });

  await withListingServer(
    createSession("buyer-user-id", "buyer"),
    service,
    async (baseUrl) => {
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

        assert.equal(response.status, 403);
      }
    },
  );

  assert.equal(serviceCalls, 0);
});

test("seller receives a safe conflict response when listing deletion is blocked", async () => {
  const listingId = new ObjectId().toHexString();
  const service = makeService({
    async delete() {
      throw new HttpError(409, "Listing cannot be deleted");
    },
  });

  await withListingServer(
    createSession("verified-seller-id", "seller"),
    service,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/listings/${listingId}`, {
        method: "DELETE",
      });

      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), {
        error: { message: "Listing cannot be deleted" },
      });
    },
  );
});

test("seller create controller passes the verified request session to the service", async () => {
  const seller = createSession("session-seller-id", "seller");
  let receivedSeller: AuthSession | null | undefined;
  const service = makeService({
    async create(_input, session) {
      receivedSeller = session;
      return makeListing({ sellerId: session?.user.id ?? "" });
    },
  });

  await withListingServer(seller, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/listings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validListing),
    });

    assert.equal(response.status, 201);
    await response.text();
  });

  assert.equal(receivedSeller?.user.id, seller.user.id);
});

test("public detail route delegates lookup to the visibility-checked service", async () => {
  const listing = makeListing();
  let requestedId: unknown;
  const service = makeService({
    async getPublicById(id) {
      requestedId = id;
      return listing;
    },
  });

  await withListingServer(null, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/listings/${listing._id.toHexString()}`,
    );

    assert.equal(response.status, 200);
    const expectedItem: unknown = JSON.parse(JSON.stringify(listing));
    const actualBody: unknown = await response.json();

    assert.deepEqual(actualBody, { item: expectedItem });
  });

  assert.equal(requestedId, listing._id.toHexString());
});


test("seller listings route requires seller authentication and returns own listings", async () => {
  const seller = createSession("verified-seller-id", "seller");
  let receivedSeller: AuthSession | null | undefined;
  let receivedQuery: unknown;

  const service = makeService({
    async listMine(query, session) {
      receivedQuery = query;
      receivedSeller = session;
      return {
        items: [makeListing()],
        page: 2,
        pageSize: 5,
        totalItems: 6,
        totalPages: 2,
      };
    },
  });

  await withListingServer(null, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/listings/mine`);
    assert.equal(response.status, 401);
  });

  await withListingServer(
    createSession("buyer-user-id", "buyer"),
    service,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/listings/mine`);
      assert.equal(response.status, 403);
    },
  );

  await withListingServer(seller, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/listings/mine?page=2&pageSize=5&status=draft`,
    );

    assert.equal(response.status, 200);
    const body = await response.json() as {
      items: unknown[];
      pagination: {
        page: number;
        pageSize: number;
        totalItems: number;
        totalPages: number;
      };
    };

    assert.equal(body.items.length, 1);
    assert.deepEqual(body.pagination, {
      page: 2,
      pageSize: 5,
      totalItems: 6,
      totalPages: 2,
    });
  });

  assert.equal(receivedSeller?.user.id, seller.user.id);
  assert.deepEqual({ ...receivedQuery as Record<string, unknown> }, {
    page: "2",
    pageSize: "5",
    status: "draft",
  });
});

test("seller detail route requires seller authentication and returns own editable listing", async () => {
  const listing = makeListing();
  const seller = createSession("verified-seller-id", "seller");
  let receivedId: unknown;
  let receivedSeller: AuthSession | null | undefined;

  const service = makeService({
    async getMineById(id, session) {
      receivedId = id;
      receivedSeller = session;
      return listing;
    },
  });

  const listingId = listing._id.toHexString();

  await withListingServer(null, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/listings/mine/${listingId}`,
    );
    assert.equal(response.status, 401);
  });

  await withListingServer(
    createSession("buyer-user-id", "buyer"),
    service,
    async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/listings/mine/${listingId}`,
      );
      assert.equal(response.status, 403);
    },
  );

  await withListingServer(seller, service, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/listings/mine/${listingId}`,
    );

    assert.equal(response.status, 200);

    const expectedItem: unknown = JSON.parse(JSON.stringify(listing));
    const actualBody: unknown = await response.json();

    assert.deepEqual(actualBody, { item: expectedItem });
  });

  assert.equal(receivedId, listingId);
  assert.equal(receivedSeller?.user.id, seller.user.id);
});
