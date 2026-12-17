import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type {
  CreateIndexesOptions,
  Filter,
  IndexSpecification,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import { test } from "node:test";
import type { Listing } from "./listing.model.js";
import {
  createListingRepository,
  type ListingCollectionPort,
} from "./listing.repository.js";
import {
  listingCreateSchema,
  listingRepositoryCreateSchema,
  listingUpdateSchema,
} from "./listing.validation.js";

const validListing = {
  title: "Used camera",
  slug: "  USED-CAMERA ",
  description: "A camera in good condition.",
  categoryId: "64b64c2f0f7a4f2c8a9b1234",
  price: 250,
  condition: "good",
  images: ["https://images.example.test/camera.jpg"],
  location: "Dhaka",
} as const;

test("listing create validation parses IDs and defaults status", () => {
  const listing = listingCreateSchema.parse(validListing);

  assert.ok(listing.categoryId instanceof ObjectId);
  assert.equal(listing.status, "draft");
  assert.equal(listing.slug, "used-camera");
  assert.equal(
    JSON.stringify(listing.categoryId),
    JSON.stringify(validListing.categoryId),
  );
});

test("public listing create excludes seller identity; trusted input validates it", () => {
  const sellerId = "better-auth-user-123";
  assert.equal(
    listingCreateSchema.safeParse({ ...validListing, sellerId }).success,
    false,
  );

  const trustedInput = listingRepositoryCreateSchema.parse({
    ...validListing,
    sellerId: ` ${sellerId} `,
  });
  assert.equal(trustedInput.sellerId, sellerId);
  assert.equal(
    listingRepositoryCreateSchema.safeParse({
      ...validListing,
      sellerId: "  ",
    }).success,
    false,
  );
  assert.equal(
    listingRepositoryCreateSchema.safeParse({
      ...validListing,
      sellerId: "x".repeat(129),
    }).success,
    false,
  );
});

test("listing validation rejects invalid prices, IDs, empty fields, and URLs", () => {
  for (const price of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      listingCreateSchema.safeParse({ ...validListing, price }).success,
      false,
    );
  }

  assert.equal(
    listingCreateSchema.safeParse({
      ...validListing,
      categoryId: "not-an-object-id",
    }).success,
    false,
  );
  assert.equal(
    listingCreateSchema.safeParse({ ...validListing, title: " " }).success,
    false,
  );
  assert.equal(
    listingCreateSchema.safeParse({ ...validListing, slug: "bad slug" })
      .success,
    false,
  );
  assert.equal(
    listingCreateSchema.safeParse({
      ...validListing,
      images: ["javascript:alert(1)"],
    }).success,
    false,
  );
  assert.equal(listingUpdateSchema.safeParse({}).success, false);
  assert.equal(
    listingUpdateSchema.safeParse({ sellerId: "another-user" }).success,
    false,
  );
});

test("listing repository stores timestamps, queries by ID, and creates indexes", async () => {
  const insertedId = new ObjectId();
  let insertedDocument: OptionalUnlessRequiredId<Listing> | undefined;
  let lastFilter: Filter<Listing> | undefined;
  let lastUpdateFilter: Filter<Listing> | undefined;
  let lastUpdate: UpdateFilter<Listing> | undefined;
  let matchedCount = 1;
  const indexes: Array<{
    index: IndexSpecification;
    options: CreateIndexesOptions | undefined;
  }> = [];

  const collection: ListingCollectionPort = {
    async insertOne(document) {
      insertedDocument = document;
      return { insertedId };
    },
    async findOne(filter) {
      lastFilter = filter;
      return null;
    },
    async updateOne(filter, update) {
      lastUpdateFilter = filter;
      lastUpdate = update;
      return { matchedCount };
    },
    async createIndex(index, options) {
      indexes.push({ index, options });
      return options?.name ?? "unnamed-index";
    },
  };
  const repository = createListingRepository(collection);
  const input = listingRepositoryCreateSchema.parse({
    ...validListing,
    sellerId: "better-auth-user-123",
  });

  const createdId = await repository.create(input);
  assert.equal(createdId, insertedId);
  assert.ok(insertedDocument);
  assert.equal(insertedDocument.sellerId, input.sellerId);
  assert.ok(insertedDocument.createdAt instanceof Date);
  assert.equal(insertedDocument.createdAt, insertedDocument.updatedAt);

  await repository.findById(insertedId);
  assert.deepEqual(lastFilter, { _id: insertedId });
  await repository.findBySlug("used-camera");
  assert.deepEqual(lastFilter, { slug: "used-camera" });

  const wasUpdated = await repository.updateById(
    insertedId,
    listingUpdateSchema.parse({
      status: "active",
      title: "Updated camera",
      price: 275,
    }),
  );
  assert.equal(wasUpdated, true);
  assert.deepEqual(lastUpdateFilter, { _id: insertedId });
  assert.ok(lastUpdate?.$set?.updatedAt instanceof Date);
  assert.equal(lastUpdate?.$set?.status, "active");
  assert.equal(lastUpdate?.$set?.title, "Updated camera");
  assert.equal(lastUpdate?.$set?.price, 275);
  assert.equal("sellerId" in (lastUpdate?.$set ?? {}), false);
  assert.equal("createdAt" in (lastUpdate?.$set ?? {}), false);

  matchedCount = 0;
  assert.equal(
    await repository.updateById(
      insertedId,
      listingUpdateSchema.parse({ status: "sold" }),
    ),
    false,
  );

  await repository.ensureIndexes();
  assert.deepEqual(indexes, [
    {
      index: { slug: 1 },
      options: { unique: true, name: "listings_slug_unique" },
    },
    {
      index: { sellerId: 1, status: 1, createdAt: -1 },
      options: { name: "listings_seller_status_created" },
    },
    {
      index: { categoryId: 1, status: 1, createdAt: -1 },
      options: { name: "listings_category_status_created" },
    },
    {
      index: { status: 1, price: 1, createdAt: -1 },
      options: { name: "listings_status_price_created" },
    },
    {
      index: { title: "text", description: "text" },
      options: { name: "listings_text_search" },
    },
  ]);
});
