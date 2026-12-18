import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import type { ReviewRecord } from "./review.model.js";
import {
  createReviewRepository,
  type ReviewCollectionPort,
} from "./review.repository.js";

test("review repository creates unique order and listing/buyer indexes", async () => {
  const indexes: Array<{
    index: Parameters<ReviewCollectionPort["createIndex"]>[0];
    options: Parameters<ReviewCollectionPort["createIndex"]>[1];
  }> = [];
  const collection: ReviewCollectionPort = {
    async insertOne() {
      return { insertedId: new ObjectId() };
    },
    async findOne() {
      return null;
    },
    find() {
      return { async toArray() { return []; } };
    },
    async countDocuments() {
      return 0;
    },
    async createIndex(index, options) {
      indexes.push({ index, options });
      return options?.name ?? "index";
    },
  };
  const repository = createReviewRepository(collection);

  await repository.ensureIndexes();

  assert.equal(indexes.length, 3);
  assert.ok(
    indexes.some(
      ({ index, options }) =>
        typeof index === "object" &&
        index !== null &&
        "orderId" in index &&
        index.orderId === 1 &&
        options?.unique === true,
    ),
  );
  assert.ok(
    indexes.some(
      ({ index }) =>
        typeof index === "object" &&
        index !== null &&
        "listingId" in index,
    ),
  );
  assert.ok(
    indexes.some(
      ({ index }) =>
        typeof index === "object" &&
        index !== null &&
        "buyerId" in index,
    ),
  );
});

test("review repository detects listing history by indexed listing ID", async () => {
  const listingId = new ObjectId();
  let actualFilter: unknown;
  const review: ReviewRecord = {
    _id: new ObjectId(),
    orderId: new ObjectId(),
    listingId,
    buyerId: "buyer-1",
    sellerId: "seller-1",
    reviewerName: "Buyer",
    rating: 5,
    comment: "Good item.",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const collection: ReviewCollectionPort = {
    async insertOne() {
      return { insertedId: review._id };
    },
    async findOne(filter) {
      actualFilter = filter;
      return review;
    },
    find() {
      return { async toArray() { return []; } };
    },
    async countDocuments() {
      return 0;
    },
    async createIndex() {
      return "index";
    },
  };
  const repository = createReviewRepository(collection);

  assert.equal(await repository.hasHistoryForListing(listingId), true);
  assert.deepEqual(actualFilter, { listingId });
});

test("review repository applies bounded pagination and stable newest-first ordering", async () => {
  const listingId = new ObjectId();
  const expected: ReviewRecord[] = [];
  let actualFilter: unknown;
  let actualOptions: unknown;
  let countFilter: unknown;
  const collection: ReviewCollectionPort = {
    async insertOne() {
      return { insertedId: new ObjectId() };
    },
    async findOne() {
      return null;
    },
    find(filter, options) {
      actualFilter = filter;
      actualOptions = options;
      return { async toArray() { return expected; } };
    },
    async countDocuments(filter) {
      countFilter = filter;
      return 11;
    },
    async createIndex() {
      return "index";
    },
  };
  const repository = createReviewRepository(collection);

  const page = await repository.listByListing(listingId, {
    page: 2,
    pageSize: 5,
  });

  assert.deepEqual(actualFilter, { listingId });
  assert.deepEqual(countFilter, { listingId });
  assert.deepEqual(actualOptions, {
    sort: { createdAt: -1, _id: -1 },
    skip: 5,
    limit: 5,
  });
  assert.deepEqual(page, {
    items: expected,
    page: 2,
    pageSize: 5,
    totalItems: 11,
    totalPages: 3,
  });
});
