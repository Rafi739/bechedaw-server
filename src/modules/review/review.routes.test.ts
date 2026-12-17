import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { PublicReview } from "./review.model.js";
import type { ReviewService } from "./review.service.js";
import {
  createListingReviewRouter,
  createReviewRouter,
} from "./review.routes.js";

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
      name: "Verified Reviewer",
      email: "private@example.test",
      emailVerified: true,
      role,
    },
  };
}

function createService(
  overrides: Partial<ReviewService> = {},
): ReviewService {
  const review: PublicReview = {
    _id: new ObjectId(),
    rating: 5,
    comment: "A clear and accurate description.",
    reviewerName: "Verified Reviewer",
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
  };
  return {
    async create() {
      return review;
    },
    async listByListing() {
      return {
        items: [review],
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
      };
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

async function withReviewServer(
  session: AuthSession | null,
  service: ReviewService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  const authenticate = createRequireAuth(async () => session);
  app.use(
    "/api/reviews",
    createReviewRouter(async () => service, authenticate),
  );
  app.use(
    "/api/listings",
    createListingReviewRouter(async () => service),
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

test("review creation requires an authenticated buyer", async () => {
  const orderId = new ObjectId().toHexString();
  let serviceCalls = 0;
  const service = createService({
    async create() {
      serviceCalls += 1;
      return {
        _id: new ObjectId(),
        rating: 5,
        comment: "A clear and accurate description.",
        reviewerName: "Verified Reviewer",
        createdAt: new Date(),
      };
    },
  });
  const body = {
    orderId,
    rating: 5,
    comment: "A clear and accurate description.",
  };

  await withReviewServer(null, service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/reviews`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 401);
  });

  await withReviewServer(
    createSession("seller-id", "seller"),
    service,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/reviews`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 403);
    },
  );
  assert.equal(serviceCalls, 0);
});

test("authenticated buyer can submit a review and public listing endpoint returns pagination", async () => {
  const orderId = new ObjectId().toHexString();
  const listingId = new ObjectId().toHexString();
  let receivedBuyer: AuthSession | null | undefined;
  let receivedReview: unknown;
  let receivedListingId: unknown;
  let receivedQuery: unknown;
  const publicReview: PublicReview = {
    _id: new ObjectId(),
    rating: 4,
    comment: "Good condition.",
    reviewerName: "Public Name",
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
  };
  const service = createService({
    async create(input, buyer) {
      receivedReview = input;
      receivedBuyer = buyer;
      return publicReview;
    },
    async listByListing(id, query) {
      receivedListingId = id;
      receivedQuery = query;
      return {
        items: [publicReview],
        page: 2,
        pageSize: 5,
        totalItems: 6,
        totalPages: 2,
      };
    },
  });
  const buyer = createSession("buyer-id", "buyer");

  await withReviewServer(buyer, service, async (baseUrl) => {
    const createResponse = await fetch(`${baseUrl}/api/reviews`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderId,
        rating: 4,
        comment: "Good condition.",
      }),
    });
    assert.equal(createResponse.status, 201);
    assert.deepEqual(receivedReview, {
      orderId,
      rating: 4,
      comment: "Good condition.",
    });
    assert.equal(receivedBuyer, buyer);

    const listResponse = await fetch(
      `${baseUrl}/api/listings/${listingId}/reviews?page=2&pageSize=5`,
    );
    assert.equal(listResponse.status, 200);
    assert.deepEqual(receivedListingId, listingId);
    assert.equal(
      JSON.stringify(receivedQuery),
      JSON.stringify({ page: "2", pageSize: "5" }),
    );
    assert.deepEqual(await listResponse.json(), {
      items: [
        {
          _id: publicReview._id.toHexString(),
          rating: 4,
          comment: publicReview.comment,
          reviewerName: publicReview.reviewerName,
          createdAt: publicReview.createdAt.toISOString(),
        },
      ],
      pagination: {
        page: 2,
        pageSize: 5,
        totalItems: 6,
        totalPages: 2,
      },
    });
  });
});
