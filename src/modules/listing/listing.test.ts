import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type {
  CreateIndexesOptions,
  Document,
  Filter,
  FindOptions,
  IndexSpecification,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import { test } from "node:test";
import type { Listing, ListingRecord } from "./listing.model.js";
import {
  createListingRepository,
  type ListingCollectionPort,
} from "./listing.repository.js";
import {
  listingCreateSchema,
  listingListQuerySchema,
  listingModerationQueueQuerySchema,
  listingApprovalInputSchema,
  listingRepositoryCreateSchema,
  listingRejectionInputSchema,
  listingSellerUpdateSchema,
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
  assert.deepEqual(listingApprovalInputSchema.parse(undefined), {});
  assert.equal(
    listingApprovalInputSchema.safeParse({
      reviewedBy: "forged-admin",
      reviewedAt: new Date(),
    }).success,
    false,
  );
  assert.equal(
    listingRejectionInputSchema.safeParse({
      rejectionReason: " ",
    }).success,
    false,
  );
  assert.equal(
    listingRejectionInputSchema.safeParse({
      rejectionReason:
        "The listing does not provide enough information about the item.",
      reviewedBy: "forged-admin",
    }).success,
    false,
  );
  assert.deepEqual(listingModerationQueueQuerySchema.parse({}), {
    page: 1,
    pageSize: 20,
  });
  assert.equal(
    listingModerationQueueQuerySchema.safeParse({ status: "draft" }).success,
    false,
  );
  assert.equal(
    listingRejectionInputSchema.safeParse({
      rejectionReason: "x".repeat(1001),
    }).success,
    false,
  );
});

test("listing repository stores timestamps, queries by ID, and creates indexes", async () => {
  const insertedId = new ObjectId();
  let insertedDocument: OptionalUnlessRequiredId<Listing> | undefined;
  let lastFilter: Filter<Listing> | undefined;
  let lastUpdateFilter: Filter<Listing> | undefined;
  let lastUpdate: UpdateFilter<Listing> | undefined;
  let lastPipeline: Document[] | undefined;
  let lastFindFilter: Filter<Listing> | undefined;
  let lastFindOptions: FindOptions | undefined;
  let lastCountFilter: Filter<Listing> | undefined;
  let lastDeleteFilter: Filter<Listing> | undefined;
  let matchedCount = 1;
  let deletedCount = 1;
  const totalItems = 21;
  let publicItems: ListingRecord[] = [];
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
    find(filter, options) {
      lastFindFilter = filter;
      lastFindOptions = options;
      return {
        async toArray() {
          return publicItems;
        },
      };
    },
    async countDocuments(filter) {
      lastCountFilter = filter;
      return totalItems;
    },
    async updateOne(filter, update) {
      lastUpdateFilter = filter;
      if (Array.isArray(update)) {
        lastPipeline = update;
      } else {
        lastUpdate = update;
      }
      return { matchedCount };
    },
    async deleteOne(filter) {
      lastDeleteFilter = filter;
      return { deletedCount };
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

  await repository.findPublicById(insertedId);
  assert.deepEqual(lastFilter, {
    _id: insertedId,
    status: "active",
    orderReservationId: { $exists: false },
  });

  await repository.findModerationById(insertedId);
  assert.deepEqual(lastFilter, { _id: insertedId, status: "draft" });

  const categoryId = new ObjectId();
  publicItems = [
    {
      _id: insertedId,
      ...insertedDocument,
      status: "active",
    },
  ];
  const publicPage = await repository.listPublic(
    listingListQuerySchema.parse({
      page: "3",
      pageSize: "10",
      search: " camera ",
      categoryId: categoryId.toHexString(),
      condition: "good",
      sort: "price-asc",
    }),
  );
  assert.deepEqual(lastFindFilter, {
    status: "active",
    orderReservationId: { $exists: false },
    categoryId,
    condition: "good",
    $text: { $search: "camera" },
  });
  assert.deepEqual(lastCountFilter, lastFindFilter);
  assert.deepEqual(lastFindOptions, {
    sort: { price: 1, _id: 1 },
    skip: 20,
    limit: 10,
  });
  assert.deepEqual(publicPage, {
    items: publicItems,
    page: 3,
    pageSize: 10,
    totalItems: 21,
    totalPages: 3,
  });

  const moderationPage = await repository.listModerationQueue(
    listingModerationQueueQuerySchema.parse({
      page: "2",
      pageSize: "5",
    }),
  );
  assert.deepEqual(lastFindFilter, { status: "draft" });
  assert.deepEqual(lastCountFilter, { status: "draft" });
  assert.deepEqual(lastFindOptions, {
    sort: { createdAt: -1, _id: -1 },
    skip: 5,
    limit: 5,
  });
  assert.deepEqual(moderationPage, {
    items: publicItems,
    page: 2,
    pageSize: 5,
    totalItems: 21,
    totalPages: 5,
  });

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

  matchedCount = 1;
  assert.equal(
    await repository.updateOwnedById(
      insertedId,
      "verified-seller-id",
      listingSellerUpdateSchema.parse({ title: "Seller update" }),
    ),
    true,
  );
  assert.deepEqual(lastUpdateFilter, {
    _id: insertedId,
    sellerId: "verified-seller-id",
    status: { $in: ["draft", "active"] },
    orderReservationId: { $exists: false },
  });
  assert.equal(lastUpdate?.$set?.title, "Seller update");
  assert.equal(lastUpdate?.$set?.status, "draft");
  assert.equal("sellerId" in (lastUpdate?.$set ?? {}), false);
  assert.deepEqual(lastUpdate?.$unset, {
    reviewedBy: "",
    reviewedAt: "",
    rejectionReason: "",
  });

  const reviewedAt = new Date("2026-03-01T12:00:00.000Z");
  matchedCount = 1;
  assert.equal(
    await repository.reviewDraftById(insertedId, {
      status: "rejected",
      reviewedBy: "verified-admin-id",
      reviewedAt,
      rejectionReason:
        "The listing does not provide enough information about the item.",
    }),
    true,
  );
  assert.deepEqual(lastUpdateFilter, {
    _id: insertedId,
    status: "draft",
  });
  assert.deepEqual(lastUpdate?.$set, {
    status: "rejected",
    reviewedBy: "verified-admin-id",
    reviewedAt,
    updatedAt: reviewedAt,
    rejectionReason:
      "The listing does not provide enough information about the item.",
  });
  matchedCount = 0;
  assert.equal(
    await repository.reviewDraftById(insertedId, {
      status: "active",
      reviewedBy: "verified-admin-id",
      reviewedAt: new Date(),
    }),
    false,
  );

  assert.equal(
    await repository.deleteOwnedById(insertedId, "verified-seller-id"),
    true,
  );
  assert.deepEqual(lastDeleteFilter, {
    _id: insertedId,
    sellerId: "verified-seller-id",
    status: { $ne: "sold" },
    orderReservationId: { $exists: false },
  });
  deletedCount = 0;
  assert.equal(
    await repository.deleteOwnedById(insertedId, "another-seller-id"),
    false,
  );

  const orderId = new ObjectId();
  matchedCount = 1;
  assert.equal(await repository.reserveForOrder(insertedId, orderId), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: insertedId,
    status: "active",
    orderReservationId: { $exists: false },
  });
  assert.equal(lastUpdate?.$set?.orderReservationId, orderId);

  assert.equal(
    await repository.releaseOrderReservation(insertedId, orderId),
    true,
  );
  assert.deepEqual(lastUpdateFilter, {
    _id: insertedId,
    status: "active",
    orderReservationId: orderId,
  });
  assert.deepEqual(lastUpdate?.$unset, { orderReservationId: "" });

  assert.equal(await repository.addReviewRating(insertedId, 4), true);
  assert.deepEqual(lastUpdateFilter, { _id: insertedId });
  assert.equal(Array.isArray(lastPipeline), true);
  const ratingPipelineSet = lastPipeline?.[0]?.$set;
  assert.ok(
    typeof ratingPipelineSet === "object" && ratingPipelineSet !== null,
  );
  assert.deepEqual(ratingPipelineSet.reviewCount, {
    $add: [{ $ifNull: ["$reviewCount", 0] }, 1],
  });
  assert.deepEqual(ratingPipelineSet.averageRating, {
    $divide: [
      {
        $add: [
          {
            $multiply: [
              { $ifNull: ["$averageRating", 0] },
              { $ifNull: ["$reviewCount", 0] },
            ],
          },
          4,
        ],
      },
      { $add: [{ $ifNull: ["$reviewCount", 0] }, 1] },
    ],
  });
  assert.ok(ratingPipelineSet.updatedAt instanceof Date);
  assert.deepEqual(Object.keys(ratingPipelineSet).sort(), [
    "averageRating",
    "reviewCount",
    "updatedAt",
  ]);

  assert.equal(await repository.sellReservedListing(insertedId, orderId), true);
  assert.equal(lastUpdate?.$set?.status, "sold");
  assert.ok(lastUpdate?.$set?.updatedAt instanceof Date);
  assert.deepEqual(Object.keys(lastUpdate?.$set ?? {}).sort(), [
    "status",
    "updatedAt",
  ]);
  assert.deepEqual(lastUpdate?.$unset, { orderReservationId: "" });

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
      index: { status: 1, createdAt: -1 },
      options: { name: "listings_status_created" },
    },
    {
      index: { title: "text", description: "text" },
      options: { name: "listings_text_search" },
    },
  ]);
});
