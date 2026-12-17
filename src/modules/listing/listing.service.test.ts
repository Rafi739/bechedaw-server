import assert from "node:assert/strict";
import { MongoServerError, ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { ListingRecord } from "./listing.model.js";
import type { ListingRepository } from "./listing.repository.js";
import { createListingService } from "./listing.service.js";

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

function makeRecord(overrides: Partial<ListingRecord> = {}): ListingRecord {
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
    status: "draft",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createRepository(
  overrides: Partial<ListingRepository> = {},
): ListingRepository {
  return {
    async create() {
      return new ObjectId();
    },
    async findById() {
      return null;
    },
    async findBySlug() {
      return null;
    },
    async findPublicById() {
      return null;
    },
    async listPublic(input) {
      return {
        items: [],
        page: input.page,
        pageSize: input.pageSize,
        totalItems: 0,
        totalPages: 0,
      };
    },
    async updateById() {
      return false;
    },
    async updateOwnedById() {
      return false;
    },
    async deleteOwnedById() {
      return false;
    },
    async ensureIndexes() {},
    ...overrides,
  };
}

test("public listing queries validate safe pagination and allowlisted filters", async () => {
  let actualQuery: Parameters<ListingRepository["listPublic"]>[0] | undefined;
  let indexCalls = 0;
  const repository = createRepository({
    async listPublic(input) {
      actualQuery = input;
      return {
        items: [],
        page: input.page,
        pageSize: input.pageSize,
        totalItems: 0,
        totalPages: 0,
      };
    },
    async ensureIndexes() {
      indexCalls += 1;
    },
  });
  const service = createListingService(repository);

  const result = await service.listPublic({
    page: "2",
    pageSize: "5",
    search: "  camera ",
    condition: "good",
    sort: "price-desc",
  });

  assert.deepEqual(actualQuery, {
    page: 2,
    pageSize: 5,
    search: "camera",
    condition: "good",
    sort: "price-desc",
  });
  assert.deepEqual(result, {
    items: [],
    page: 2,
    pageSize: 5,
    totalItems: 0,
    totalPages: 0,
  });
  assert.equal(indexCalls, 1);

  for (const query of [
    { page: "0" },
    { page: "1000001" },
    { pageSize: "101" },
    { sort: "random" },
    { status: "draft" },
    { categoryId: "not-an-object-id" },
    { condition: "unknown" },
    { search: " " },
  ]) {
    await assert.rejects(
      service.listPublic(query),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
});

test("public detail lookup validates IDs and returns only repository-approved results", async () => {
  const listing = makeRecord({ status: "active" });
  let actualId: ObjectId | undefined;
  const service = createListingService(
    createRepository({
      async findPublicById(id) {
        actualId = id;
        return listing;
      },
    }),
  );

  assert.equal(
    await service.getPublicById(listing._id.toHexString()),
    listing,
  );
  assert.equal(actualId?.toHexString(), listing._id.toHexString());

  await assert.rejects(
    service.getPublicById("invalid-id"),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );

  const missing = createListingService(createRepository());
  await assert.rejects(
    missing.getPublicById(listing._id.toHexString()),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
});

test("seller creation derives sellerId and draft status from trusted context", async () => {
  const seller = createSession("verified-seller-id", "seller");
  const listingId = new ObjectId();
  const createdListing = makeRecord({
    _id: listingId,
    sellerId: seller.user.id,
  });
  let createdInput: Parameters<ListingRepository["create"]>[0] | undefined;
  let indexCalls = 0;
  const repository = createRepository({
    async create(input) {
      createdInput = input;
      return listingId;
    },
    async findById() {
      return createdListing;
    },
    async ensureIndexes() {
      indexCalls += 1;
    },
  });
  const service = createListingService(repository);

  const result = await service.create(validListing, seller);
  assert.equal(result, createdListing);
  assert.equal(createdInput?.sellerId, seller.user.id);
  assert.equal(createdInput?.status, "draft");
  assert.equal(indexCalls, 1);
});

test("seller creation rejects client-supplied identity and moderation status", async () => {
  let createCalls = 0;
  let indexCalls = 0;
  const service = createListingService(
    createRepository({
      async create() {
        createCalls += 1;
        return new ObjectId();
      },
      async ensureIndexes() {
        indexCalls += 1;
      },
    }),
  );
  const seller = createSession("verified-seller-id", "seller");

  for (const input of [
    { ...validListing, sellerId: "another-seller" },
    { ...validListing, status: "active" },
  ]) {
    await assert.rejects(
      service.create(input, seller),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }

  assert.equal(createCalls, 0);
  assert.equal(indexCalls, 0);
});

test("seller writes require an authenticated seller role", async () => {
  const service = createListingService(createRepository());

  await assert.rejects(
    service.create(validListing, null),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 401,
  );
  await assert.rejects(
    service.create(validListing, createSession("buyer-id", "buyer")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
});

test("seller update uses session ownership and rejects protected fields", async () => {
  const seller = createSession("verified-seller-id", "seller");
  const listing = makeRecord({ sellerId: seller.user.id });
  let updateSellerId: string | undefined;
  let updatePatch: Parameters<ListingRepository["updateOwnedById"]>[2] | undefined;
  const service = createListingService(
    createRepository({
      async updateOwnedById(_id, sellerId, patch) {
        updateSellerId = sellerId;
        updatePatch = patch;
        return true;
      },
      async findById() {
        return listing;
      },
    }),
  );

  const updated = await service.update(
    listing._id.toHexString(),
    { title: "Updated camera" },
    seller,
  );
  assert.equal(updated, listing);
  assert.equal(updateSellerId, seller.user.id);
  assert.equal(updatePatch?.title, "Updated camera");

  for (const input of [
    { status: "active" },
    { sellerId: "another-seller" },
    {},
  ]) {
    await assert.rejects(
      service.update(listing._id.toHexString(), input, seller),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
});

test("seller update and delete conceal listings not owned by the session user", async () => {
  const seller = createSession("verified-seller-id", "seller");
  const listingId = new ObjectId();
  const service = createListingService(createRepository());

  await assert.rejects(
    service.update(listingId.toHexString(), { title: "Not mine" }, seller),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
  await assert.rejects(
    service.delete(listingId.toHexString(), seller),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
});

test("duplicate listing slugs return conflict and index failures block writes", async () => {
  const duplicateError = new MongoServerError({
    message: "duplicate slug",
    code: 11000,
    keyPattern: { slug: 1 },
  });
  const seller = createSession("verified-seller-id", "seller");
  const duplicateService = createListingService(
    createRepository({
      async create() {
        throw duplicateError;
      },
    }),
  );

  await assert.rejects(
    duplicateService.create(validListing, seller),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );

  let indexAttempts = 0;
  let createCalls = 0;
  const indexService = createListingService(
    createRepository({
      async ensureIndexes() {
        indexAttempts += 1;
        if (indexAttempts === 1) {
          throw new Error("index creation failed");
        }
      },
      async create() {
        createCalls += 1;
        return new ObjectId();
      },
      async findById() {
        return makeRecord();
      },
    }),
  );

  await assert.rejects(indexService.create(validListing, seller));
  await indexService.create(validListing, seller);
  assert.equal(indexAttempts, 2);
  assert.equal(createCalls, 1);
});
