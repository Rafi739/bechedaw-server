import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type {
  CreateIndexesOptions,
  Filter,
  FindOptions,
  IndexSpecification,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import { test } from "node:test";
import type { Order, OrderRecord } from "./order.model.js";
import {
  canTransitionOrderStatus,
  ORDER_STATUSES,
} from "./order.model.js";
import {
  createOrderRepository,
  type OrderCollectionPort,
} from "./order.repository.js";
import {
  orderCreateSchema,
  orderListQuerySchema,
  orderTransitionInputSchema,
} from "./order.validation.js";

test("order schemas accept only a listing ID and safe pagination", () => {
  const listingId = new ObjectId();
  assert.equal(
    orderCreateSchema.parse({ listingId: listingId.toHexString() }).listingId
      .toHexString(),
    listingId.toHexString(),
  );
  assert.equal(
    orderCreateSchema.safeParse({
      listingId: listingId.toHexString(),
      buyerId: "forged-buyer",
    }).success,
    false,
  );
  assert.equal(
    orderCreateSchema.safeParse({
      listingId: "invalid-id",
      sellerId: "forged-seller",
    }).success,
    false,
  );
  assert.deepEqual(orderListQuerySchema.parse({}), {
    page: 1,
    pageSize: 20,
  });
  assert.deepEqual(orderListQuerySchema.parse({ page: "3", status: "pending" }), {
    page: 3,
    pageSize: 20,
    status: "pending",
  });

  for (const query of [
    { page: "0" },
    { pageSize: "101" },
    { status: "unknown" },
    { sellerId: "forged-seller" },
  ]) {
    assert.equal(orderListQuerySchema.safeParse(query).success, false);
  }

  assert.deepEqual(orderTransitionInputSchema.parse(undefined), {});
  assert.equal(
    orderTransitionInputSchema.safeParse({ buyerId: "forged-buyer" }).success,
    false,
  );
  assert.equal(
    orderTransitionInputSchema.safeParse({ sellerId: "forged-seller" })
      .success,
    false,
  );
});

test("order statuses expose only the supported state transitions", () => {
  assert.deepEqual(ORDER_STATUSES, [
    "pending",
    "confirmed",
    "rejected",
    "cancelled",
    "delivered",
  ]);
  assert.equal(canTransitionOrderStatus("pending", "confirmed"), true);
  assert.equal(canTransitionOrderStatus("pending", "rejected"), true);
  assert.equal(canTransitionOrderStatus("pending", "cancelled"), true);
  assert.equal(canTransitionOrderStatus("confirmed", "delivered"), true);
  assert.equal(canTransitionOrderStatus("confirmed", "cancelled"), false);
  assert.equal(canTransitionOrderStatus("rejected", "confirmed"), false);
  assert.equal(canTransitionOrderStatus("delivered", "rejected"), false);
});

test("order repository scopes reads, paginates, transitions conditionally, and creates indexes", async () => {
  const id = new ObjectId();
  const listingId = new ObjectId();
  let insertedDocument: OptionalUnlessRequiredId<Order> | undefined;
  let lastFindFilter: Filter<Order> | undefined;
  let lastFindOptions: FindOptions | undefined;
  let lastCountFilter: Filter<Order> | undefined;
  let lastUpdateFilter: Filter<Order> | undefined;
  let lastUpdate: UpdateFilter<Order> | undefined;
  let matchedCount = 1;
  const indexes: Array<{
    index: IndexSpecification;
    options: CreateIndexesOptions | undefined;
  }> = [];
  const item: OrderRecord = {
    _id: id,
    buyerId: "buyer-1",
    sellerId: "seller-1",
    listingId,
    listingSnapshot: {
      title: "Used camera",
      price: 250,
      image: "https://images.example.test/camera.jpg",
    },
    quantity: 1,
    totalAmount: 250,
    status: "pending",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
  const collection: OrderCollectionPort = {
    async insertOne(document) {
      insertedDocument = document;
      return { insertedId: id };
    },
    async findOne(filter) {
      lastFindFilter = filter;
      return item;
    },
    find(filter, options) {
      lastFindFilter = filter;
      lastFindOptions = options;
      return {
        async toArray() {
          return [item];
        },
      };
    },
    async countDocuments(filter) {
      lastCountFilter = filter;
      return 21;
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
  const repository = createOrderRepository(collection);

  assert.equal(await repository.hasHistoryForListing(listingId), true);
  assert.deepEqual(lastFindFilter, { listingId });

  await repository.create(id, {
    buyerId: item.buyerId,
    sellerId: item.sellerId,
    listingId,
    listingSnapshot: item.listingSnapshot,
    quantity: 1,
    totalAmount: item.totalAmount,
  });
  assert.equal(insertedDocument?._id, id);
  assert.equal(insertedDocument?.status, "pending");
  assert.equal(insertedDocument?.paymentStatus, "unpaid");
  assert.equal(insertedDocument?.quantity, 1);
  assert.ok(insertedDocument?.createdAt instanceof Date);
  assert.equal(insertedDocument?.createdAt, insertedDocument?.updatedAt);

  await repository.findByParticipant(id, "buyer-1");
  assert.deepEqual(lastFindFilter, {
    _id: id,
    $or: [{ buyerId: "buyer-1" }, { sellerId: "buyer-1" }],
  });

  const page = await repository.listByBuyer("buyer-1", {
    page: 2,
    pageSize: 5,
    status: "pending",
  });
  assert.deepEqual(lastFindFilter, { buyerId: "buyer-1", status: "pending" });
  assert.deepEqual(lastCountFilter, lastFindFilter);
  assert.deepEqual(lastFindOptions, {
    sort: { createdAt: -1, _id: -1 },
    skip: 5,
    limit: 5,
  });
  assert.deepEqual(page, {
    items: [item],
    page: 2,
    pageSize: 5,
    totalItems: 21,
    totalPages: 5,
  });

  assert.equal(
    await repository.listBySeller("seller-1", {
      page: 1,
      pageSize: 20,
    }).then((result) => result.items.length),
    1,
  );
  assert.deepEqual(lastFindFilter, { sellerId: "seller-1" });

  assert.equal(await repository.cancelPendingByBuyer(id, "buyer-1"), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: id,
    buyerId: "buyer-1",
    status: "pending",
    $or: [
      { paymentStatus: "unpaid" },
      { paymentStatus: { $exists: false } },
    ],
  });
  assert.equal(lastUpdate?.$set?.status, "cancelled");

  assert.equal(await repository.confirmPendingBySeller(id, "seller-1"), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: id,
    sellerId: "seller-1",
    status: "pending",
    paymentStatus: { $ne: "requires_review" },
  });
  assert.equal(lastUpdate?.$set?.status, "confirmed");

  assert.equal(await repository.rejectPendingBySeller(id, "seller-1"), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: id,
    sellerId: "seller-1",
    status: "pending",
    $or: [
      { paymentStatus: "unpaid" },
      { paymentStatus: { $exists: false } },
    ],
  });
  assert.equal(lastUpdate?.$set?.status, "rejected");
  assert.equal(await repository.deliverConfirmedBySeller(id, "seller-1"), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: id,
    sellerId: "seller-1",
    status: "confirmed",
    paymentStatus: { $ne: "requires_review" },
  });
  assert.equal(lastUpdate?.$set?.status, "delivered");

  matchedCount = 0;
  assert.equal(await repository.deliverConfirmedBySeller(id, "seller-1"), false);

  matchedCount = 1;
  assert.equal(await repository.markPaymentPaid(id, "buyer-1", new ObjectId()), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: id,
    buyerId: "buyer-1",
    status: { $in: ["pending", "confirmed"] },
    $or: [
      { paymentStatus: "unpaid" },
      { paymentStatus: { $exists: false } },
    ],
  });
  assert.equal(lastUpdate?.$set?.paymentStatus, "paid");

  assert.equal(await repository.markPaymentReview(id, "buyer-1", new ObjectId()), true);
  assert.deepEqual(lastUpdateFilter, {
    _id: id,
    buyerId: "buyer-1",
    paymentStatus: { $ne: "paid" },
  });
  assert.equal(lastUpdate?.$set?.paymentStatus, "requires_review");

  await repository.ensureIndexes();
  assert.deepEqual(indexes, [
    {
      index: { buyerId: 1, createdAt: -1, _id: -1 },
      options: { name: "orders_buyer_created" },
    },
    {
      index: { sellerId: 1, createdAt: -1, _id: -1 },
      options: { name: "orders_seller_created" },
    },
    {
      index: { listingId: 1 },
      options: {
        unique: true,
        name: "orders_one_pending_per_listing",
        partialFilterExpression: { status: "pending" },
      },
    },
    {
      index: { listingId: 1, status: 1 },
      options: { name: "orders_listing_status" },
    },
  ]);
});
