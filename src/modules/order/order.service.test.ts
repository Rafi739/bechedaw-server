import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { ListingRecord } from "../listing/listing.model.js";
import type { ListingRepository } from "../listing/listing.repository.js";
import type { OrderRecord } from "./order.model.js";
import type {
  OrderCreateDocumentInput,
  OrderPage,
  OrderRepository,
} from "./order.repository.js";
import {
  createOrderService,
  type OrderTransactionRunner,
} from "./order.service.js";
import type { OrderListQueryInput } from "./order.validation.js";

const listingId = new ObjectId("64b64c2f0f7a4f2c8a9b1234");
const sellerId = "better-auth-seller-123";
const buyerId = "better-auth-buyer-456";
const otherBuyerId = "better-auth-buyer-789";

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

function makeListing(
  overrides: Partial<ListingRecord> = {},
): ListingRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: listingId,
    sellerId,
    title: "Used camera",
    slug: "used-camera",
    description: "A camera in good condition.",
    categoryId: new ObjectId("64b64c2f0f7a4f2c8a9b5678"),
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

function pageFor(
  items: OrderRecord[],
  input: OrderListQueryInput,
): OrderPage {
  const skip = (input.page - 1) * input.pageSize;
  const pageItems = items.slice(skip, skip + input.pageSize);
  return {
    items: pageItems,
    page: input.page,
    pageSize: input.pageSize,
    totalItems: items.length,
    totalPages: Math.ceil(items.length / input.pageSize),
  };
}

function createHarness(initialListing = makeListing()) {
  let listing = initialListing;
  const orders: OrderRecord[] = [];
  let indexCalls = 0;

  const orderRepository: OrderRepository = {
    async create(id, input: OrderCreateDocumentInput) {
      const now = new Date();
      orders.push({
        _id: id,
        ...input,
        status: "pending",
        paymentStatus: "unpaid",
        createdAt: now,
        updatedAt: now,
      });
    },
    async findById(id) {
      return orders.find((order) => order._id.equals(id)) ?? null;
    },
    async hasHistoryForListing(listingId) {
      return orders.some((order) => order.listingId.equals(listingId));
    },
    async findByParticipant(id, participantId) {
      return (
        orders.find(
          (order) =>
            order._id.equals(id) &&
            (order.buyerId === participantId ||
              order.sellerId === participantId),
        ) ?? null
      );
    },
    async listByBuyer(ownerId, input) {
      return pageFor(
        orders.filter(
          (order) =>
            order.buyerId === ownerId &&
            (input.status === undefined || order.status === input.status),
        ),
        input,
      );
    },
    async listBySeller(ownerId, input) {
      return pageFor(
        orders.filter(
          (order) =>
            order.sellerId === ownerId &&
            (input.status === undefined || order.status === input.status),
        ),
        input,
      );
    },
    async cancelPendingByBuyer(id, ownerId) {
      return transitionOrder(id, ownerId, "buyerId", "pending", "cancelled");
    },
    async confirmPendingBySeller(id, ownerId) {
      return transitionOrder(id, ownerId, "sellerId", "pending", "confirmed");
    },
    async rejectPendingBySeller(id, ownerId) {
      return transitionOrder(id, ownerId, "sellerId", "pending", "rejected");
    },
    async deliverConfirmedBySeller(id, ownerId) {
      return transitionOrder(id, ownerId, "sellerId", "confirmed", "delivered");
    },
    async markPaymentPaid(id, ownerId, paymentId) {
      const order = orders.find(
        (candidate) =>
          candidate._id.equals(id) &&
          candidate.buyerId === ownerId &&
          (candidate.paymentStatus === undefined ||
            candidate.paymentStatus === "unpaid"),
      );
      if (!order) {
        return false;
      }
      order.paymentStatus = "paid";
      order.paymentId = paymentId;
      return true;
    },
    async markPaymentReview(id, ownerId, paymentId) {
      const order = orders.find(
        (candidate) =>
          candidate._id.equals(id) &&
          candidate.buyerId === ownerId &&
          candidate.paymentStatus !== "paid",
      );
      if (!order) {
        return false;
      }
      order.paymentStatus = "requires_review";
      order.paymentId = paymentId;
      return true;
    },
    async ensureIndexes() {
      indexCalls += 1;
    },
  };

  function transitionOrder(
    id: ObjectId,
    ownerId: string,
    ownerField: "buyerId" | "sellerId",
    current: OrderRecord["status"],
    next: OrderRecord["status"],
  ): boolean {
    const order = orders.find(
      (candidate) =>
        candidate._id.equals(id) &&
        candidate[ownerField] === ownerId &&
        candidate.status === current,
    );
    if (!order) {
      return false;
    }
    order.status = next;
    order.updatedAt = new Date();
    return true;
  }

  const listingRepository: ListingRepository = {
    async create() {
      return new ObjectId();
    },
    async findById(id) {
      return listing._id.equals(id) ? listing : null;
    },
    async findBySlug() {
      return null;
    },
    async findPublicById(id) {
      return listing._id.equals(id) &&
        listing.status === "active" &&
        listing.orderReservationId === undefined
        ? listing
        : null;
    },
    async findOwnedById() {
      return null;
    },
    async listPublic(input) {
      const visible =
        listing.status === "active" &&
        listing.orderReservationId === undefined;
      const items = visible ? [listing] : [];
      const skip = (input.page - 1) * input.pageSize;
      const pageItems = items.slice(skip, skip + input.pageSize);
      return {
        items: pageItems,
        page: input.page,
        pageSize: input.pageSize,
        totalItems: items.length,
        totalPages: Math.ceil(items.length / input.pageSize),
      };
    },
    async listBySeller(sellerId, input) {
      const visible =
        listing.sellerId === sellerId &&
        (!input.status || listing.status === input.status);
      const items = visible ? [listing] : [];
      const skip = (input.page - 1) * input.pageSize;

      return {
        items: items.slice(skip, skip + input.pageSize),
        page: input.page,
        pageSize: input.pageSize,
        totalItems: items.length,
        totalPages: Math.ceil(items.length / input.pageSize),
      };
    },
    async findModerationById() {
      return null;
    },
    async listModerationQueue(input) {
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
    async reserveForOrder(id, orderId) {
      if (
        !listing._id.equals(id) ||
        listing.status !== "active" ||
        listing.orderReservationId !== undefined
      ) {
        return false;
      }
      listing.orderReservationId = orderId;
      return true;
    },
    async releaseOrderReservation(id, orderId) {
      if (
        !listing._id.equals(id) ||
        listing.status !== "active" ||
        !listing.orderReservationId?.equals(orderId)
      ) {
        return false;
      }
      delete listing.orderReservationId;
      return true;
    },
    async sellReservedListing(id, orderId) {
      if (
        !listing._id.equals(id) ||
        listing.status !== "active" ||
        !listing.orderReservationId?.equals(orderId)
      ) {
        return false;
      }
      listing.status = "sold";
      delete listing.orderReservationId;
      return true;
    },
    async addReviewRating() {
      return false;
    },
    async reviewDraftById() {
      return false;
    },
    async ensureIndexes() {
      indexCalls += 1;
    },
  };

  let transactionTail: Promise<void> = Promise.resolve();
  const runTransaction: OrderTransactionRunner = async <Result extends object>(
    operation: (
      transaction: {
        orders: OrderRepository;
        listings: Pick<
          ListingRepository,
          | "findById"
          | "reserveForOrder"
          | "releaseOrderReservation"
          | "sellReservedListing"
        >;
      },
    ) => Promise<Result>,
  ): Promise<Result> => {
    const previous = transactionTail;
    let release: (() => void) | undefined;
    transactionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;

    const listingSnapshot: ListingRecord = { ...listing };
    const orderSnapshot = orders.map((order) => ({ ...order }));
    try {
      return await operation({
        orders: orderRepository,
        listings: listingRepository,
      });
    } catch (error) {
      listing = listingSnapshot;
      orders.splice(0, orders.length, ...orderSnapshot);
      throw error;
    } finally {
      release?.();
    }
  };

  return {
    orders,
    orderRepository,
    listingRepository,
    runTransaction,
    service: createOrderService(
      orderRepository,
      listingRepository,
      runTransaction,
    ),
    get listing() {
      return listing;
    },
    get indexCalls() {
      return indexCalls;
    },
  };
}

function orderId(order: OrderRecord): string {
  return order._id.toHexString();
}

test("buyer creation snapshots listing data and reserves the listing", async () => {
  const harness = createHarness();
  const buyer = createSession(buyerId, "buyer");
  const order = await harness.service.create(
    { listingId: listingId.toHexString() },
    buyer,
  );

  assert.equal(order.buyerId, buyer.user.id);
  assert.equal(order.sellerId, sellerId);
  assert.equal(order.listingId.toHexString(), listingId.toHexString());
  assert.deepEqual(order.listingSnapshot, {
    title: "Used camera",
    price: 250,
    image: "https://images.example.test/camera.jpg",
  });
  assert.equal(order.quantity, 1);
  assert.equal(order.totalAmount, 250);
  assert.equal(order.status, "pending");
  assert.ok(harness.listing.orderReservationId?.equals(order._id));
  assert.equal(harness.listing.status, "active");
  assert.equal(harness.orders.length, 1);
  assert.equal(harness.indexCalls, 2);

  for (const body of [
    { listingId: listingId.toHexString(), buyerId: "forged-buyer" },
    { listingId: listingId.toHexString(), sellerId: "forged-seller" },
    { listingId: listingId.toHexString(), quantity: 100 },
    { listingId: listingId.toHexString(), totalAmount: 1 },
  ]) {
    const freshHarness = createHarness();
    await assert.rejects(
      freshHarness.service.create(body, buyer),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
    assert.equal(freshHarness.orders.length, 0);
    assert.equal(freshHarness.listing.orderReservationId, undefined);
  }
});

test("only active, unreserved listings can be ordered and self-purchase is rejected", async () => {
  for (const status of ["draft", "rejected", "sold", "archived"] as const) {
    const harness = createHarness(makeListing({ status }));
    await assert.rejects(
      harness.service.create(
        { listingId: listingId.toHexString() },
        createSession(buyerId, "buyer"),
      ),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 409,
    );
    assert.equal(harness.orders.length, 0);
  }

  const reservedHarness = createHarness(
    makeListing({ orderReservationId: new ObjectId() }),
  );
  await assert.rejects(
    reservedHarness.service.create(
      { listingId: listingId.toHexString() },
      createSession(buyerId, "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );

  const selfPurchase = createHarness(makeListing({ sellerId: buyerId }));
  await assert.rejects(
    selfPurchase.service.create(
      { listingId: listingId.toHexString() },
      createSession(buyerId, "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal(selfPurchase.orders.length, 0);
});

test("buyer and seller reads are scoped to their authenticated ownership", async () => {
  const harness = createHarness();
  const buyer = createSession(buyerId, "buyer");
  const order = await harness.service.create(
    { listingId: listingId.toHexString() },
    buyer,
  );

  assert.deepEqual(
    (await harness.service.listMine({}, buyer)).items,
    [order],
  );
  assert.deepEqual(
    (await harness.service.listSeller({}, createSession(sellerId, "seller")))
      .items,
    [order],
  );
  assert.equal(await harness.service.getById(orderId(order), buyer), order);
  assert.equal(
    await harness.service.getById(
      orderId(order),
      createSession(sellerId, "seller"),
    ),
    order,
  );
  await assert.rejects(
    harness.service.getById(
      orderId(order),
      createSession(otherBuyerId, "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
  await assert.rejects(
    harness.service.getById(
    orderId(order),
    createSession("another-seller", "seller"),
    ),
    (error: unknown) =>
    error instanceof HttpError && error.statusCode === 404,
  );
  await assert.rejects(
    harness.service.listMine({}, createSession(sellerId, "seller")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
});

test("seller confirmation sells the reserved listing and delivery follows confirmation", async () => {
  const harness = createHarness();
  const order = await harness.service.create(
    { listingId: listingId.toHexString() },
    createSession(buyerId, "buyer"),
  );

  const confirmed = await harness.service.confirm(
    orderId(order),
    {},
    createSession(sellerId, "seller"),
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(harness.listing.status, "sold");
  assert.equal(harness.listing.orderReservationId, undefined);
  assert.equal(
    (await harness.listingRepository.listPublic({
      page: 1,
      pageSize: 20,
      sort: "newest",
    })).totalItems,
    0,
  );

  const delivered = await harness.service.deliver(
    orderId(order),
    {},
    createSession(sellerId, "seller"),
  );
  assert.equal(delivered.status, "delivered");
});

test("seller rejection and buyer cancellation restore listing availability", async () => {
  const rejectedHarness = createHarness();
  const firstOrder = await rejectedHarness.service.create(
    { listingId: listingId.toHexString() },
    createSession(buyerId, "buyer"),
  );

  const rejected = await rejectedHarness.service.reject(
    orderId(firstOrder),
    {},
    createSession(sellerId, "seller"),
  );
  assert.equal(rejected.status, "rejected");
  assert.equal(rejectedHarness.listing.status, "active");
  assert.equal(rejectedHarness.listing.orderReservationId, undefined);

  const replacementOrder = await rejectedHarness.service.create(
    { listingId: listingId.toHexString() },
    createSession(otherBuyerId, "buyer"),
  );
  assert.equal(replacementOrder.status, "pending");

  const cancelledHarness = createHarness();
  const cancellable = await cancelledHarness.service.create(
    { listingId: listingId.toHexString() },
    createSession(buyerId, "buyer"),
  );
  const cancelled = await cancelledHarness.service.cancel(
    orderId(cancellable),
    {},
    createSession(buyerId, "buyer"),
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelledHarness.listing.status, "active");
  assert.equal(cancelledHarness.listing.orderReservationId, undefined);
  assert.equal(
    (
      await cancelledHarness.service.create(
        { listingId: listingId.toHexString() },
        createSession(otherBuyerId, "buyer"),
      )
    ).status,
    "pending",
  );
});

test("wrong owners, invalid transitions, forged fields, and invalid IDs fail safely", async () => {
  const harness = createHarness();
  const buyer = createSession(buyerId, "buyer");
  const seller = createSession(sellerId, "seller");
  const order = await harness.service.create(
    { listingId: listingId.toHexString() },
    buyer,
  );

  await assert.rejects(
    harness.service.cancel(orderId(order), {}, createSession(otherBuyerId, "buyer")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
  await assert.rejects(
    harness.service.confirm(orderId(order), {}, createSession("other-seller", "seller")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
  await assert.rejects(
    harness.service.confirm(
      orderId(order),
      { sellerId: "forged-seller" },
      seller,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.cancel(
      orderId(order),
      { buyerId: "forged-buyer" },
      buyer,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.deliver(orderId(order), {}, seller),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  await assert.rejects(
    harness.service.getById("invalid-id", buyer),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.create(
      { listingId: "invalid-id" },
      buyer,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
});

test("unauthenticated and wrong-role users cannot use buyer or seller operations", async () => {
  const harness = createHarness();
  const body = { listingId: listingId.toHexString() };
  await assert.rejects(
    harness.service.create(body, null),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 401,
  );
  await assert.rejects(
    harness.service.create(body, createSession(sellerId, "seller")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  await assert.rejects(
    harness.service.listSeller({}, createSession(buyerId, "buyer")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
});

test("concurrent buyers cannot reserve the same one-off listing", async () => {
  const harness = createHarness();
  const outcomes = await Promise.allSettled([
    harness.service.create(
      { listingId: listingId.toHexString() },
      createSession(buyerId, "buyer"),
    ),
    harness.service.create(
      { listingId: listingId.toHexString() },
      createSession(otherBuyerId, "buyer"),
    ),
  ]);
  assert.equal(
    outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    1,
  );
  assert.equal(
    outcomes.filter((outcome) => outcome.status === "rejected").length,
    1,
  );
  assert.equal(harness.orders.length, 1);
  assert.ok(harness.listing.orderReservationId);
});

test("failed order writes roll back the listing reservation", async () => {
  const harness = createHarness();
  const originalCreate = harness.orderRepository.create;
  harness.orderRepository.create = async () => {
    throw new Error("simulated insert failure");
  };

  await assert.rejects(
    harness.service.create(
      { listingId: listingId.toHexString() },
      createSession(buyerId, "buyer"),
    ),
    /simulated insert failure/,
  );
  assert.equal(harness.listing.orderReservationId, undefined);
  assert.equal(harness.orders.length, 0);
  harness.orderRepository.create = originalCreate;
});

test("missing listings return not found without creating an order", async () => {
  const missingId = new ObjectId("64b64c2f0f7a4f2c8a9b9999");
  const harness = createHarness();
  await assert.rejects(
    harness.service.create(
      { listingId: missingId.toHexString() },
      createSession(buyerId, "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
  assert.equal(harness.orders.length, 0);
});
