import assert from "node:assert/strict";
import { MongoServerError, ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { ListingRecord } from "../listing/listing.model.js";
import type { ListingRepository } from "../listing/listing.repository.js";
import type { OrderRecord } from "../order/order.model.js";
import type { ReviewRecord } from "./review.model.js";
import type {
  ReviewPage,
  ReviewRepository,
} from "./review.repository.js";
import {
  createReviewService,
  type ReviewTransactionRepositories,
  type ReviewTransactionRunner,
} from "./review.service.js";

type State = {
  order: OrderRecord;
  listing: ListingRecord;
  reviews: ReviewRecord[];
};

function createSession(
  userId: string,
  role: AuthSession["user"]["role"] = "buyer",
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

function makeState(overrides: {
  orderStatus?: OrderRecord["status"];
  buyerId?: string;
  sellerId?: string;
  listingSellerId?: string;
  listingStatus?: ListingRecord["status"];
  averageRating?: number;
  reviewCount?: number;
} = {}): State {
  const now = new Date("2026-03-01T00:00:00.000Z");
  const listingId = new ObjectId();
  const sellerId = overrides.sellerId ?? "seller-1";
  return {
    order: {
      _id: new ObjectId(),
      buyerId: overrides.buyerId ?? "buyer-1",
      sellerId,
      listingId,
      listingSnapshot: { title: "Used camera", price: 250 },
      quantity: 1,
      totalAmount: 250,
      status: overrides.orderStatus ?? "delivered",
      createdAt: now,
      updatedAt: now,
    },
    listing: {
      _id: listingId,
      sellerId: overrides.listingSellerId ?? sellerId,
      title: "Used camera",
      slug: "used-camera",
      description: "A used camera.",
      categoryId: new ObjectId(),
      price: 250,
      condition: "good",
      images: [],
      location: "Dhaka",
      status: overrides.listingStatus ?? "sold",
      averageRating: overrides.averageRating,
      reviewCount: overrides.reviewCount,
      createdAt: now,
      updatedAt: now,
    },
    reviews: [],
  };
}

function cloneState(state: State): State {
  return {
    order: { ...state.order, listingSnapshot: { ...state.order.listingSnapshot } },
    listing: { ...state.listing },
    reviews: state.reviews.map((review) => ({ ...review })),
  };
}

function duplicateReviewError(): MongoServerError {
  return new MongoServerError({
    message: "Duplicate review order",
    code: 11000,
    keyPattern: { orderId: 1 },
  });
}

function createHarness(
  initial: State = makeState(),
  options: { failAggregate?: boolean } = {},
) {
  let state = cloneState(initial);
  let indexCalls = 0;

  function makeReviewRepository(target: State): ReviewRepository {
    return {
      async create(id, input) {
        if (target.reviews.some((review) => review.orderId.equals(input.orderId))) {
          throw duplicateReviewError();
        }
        const now = new Date();
        target.reviews.push({
          _id: id,
          ...input,
          createdAt: now,
          updatedAt: now,
        });
      },
      async findByOrder(orderId) {
        return target.reviews.find((review) => review.orderId.equals(orderId)) ?? null;
      },
      async hasHistoryForListing(listingId) {
        return target.reviews.some((review) => review.listingId.equals(listingId));
      },
      async listByListing(listingId, input): Promise<ReviewPage> {
        const matching = target.reviews
          .filter((review) => review.listingId.equals(listingId))
          .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        const skip = (input.page - 1) * input.pageSize;
        const items = matching.slice(skip, skip + input.pageSize);
        return {
          items,
          page: input.page,
          pageSize: input.pageSize,
          totalItems: matching.length,
          totalPages: Math.ceil(matching.length / input.pageSize),
        };
      },
      async ensureIndexes() {
        indexCalls += 1;
      },
    };
  }

  function makeTransactionRepositories(target: State): ReviewTransactionRepositories {
    const repository = makeReviewRepository(target);
    return {
      orders: {
        async findById(id) {
          return target.order._id.equals(id) ? target.order : null;
        },
      },
      listings: {
        async findById(id) {
          return target.listing._id.equals(id) ? target.listing : null;
        },
        async findPublicById(id) {
          return target.listing._id.equals(id) &&
            target.listing.status === "active" &&
            !target.listing.orderReservationId
            ? target.listing
            : null;
        },
        async addReviewRating(id, rating) {
          if (options.failAggregate) {
            throw new Error("aggregate update failed");
          }
          if (!target.listing._id.equals(id)) return false;
          const currentCount = target.listing.reviewCount ?? 0;
          const currentRating = target.listing.averageRating ?? 0;
          target.listing.reviewCount = currentCount + 1;
          target.listing.averageRating =
            (currentRating * currentCount + rating) / target.listing.reviewCount;
          return true;
        },
      },
      reviews: repository,
    };
  }

  let transactionTail: Promise<void> = Promise.resolve();
  const runTransaction: ReviewTransactionRunner = async <Result extends object>(
    operation: (transaction: ReviewTransactionRepositories) => Promise<Result>,
  ): Promise<Result> => {
    const previous = transactionTail;
    let release = (): void => {};
    transactionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;

    const draft = cloneState(state);
    try {
      const result = await operation(makeTransactionRepositories(draft));
      state = draft;
      return result;
    } finally {
      release();
    }
  };

  const rootRepository: ReviewRepository = {
    async create(id, input) {
      return makeReviewRepository(state).create(id, input);
    },
    async findByOrder(orderId) {
      return makeReviewRepository(state).findByOrder(orderId);
    },
    async hasHistoryForListing(listingId) {
      return makeReviewRepository(state).hasHistoryForListing(listingId);
    },
    async listByListing(listingId, input) {
      return makeReviewRepository(state).listByListing(listingId, input);
    },
    async ensureIndexes() {
      indexCalls += 1;
    },
  };
  const listings = {
    async findById(id: ObjectId) {
      return state.listing._id.equals(id) ? state.listing : null;
    },
    async findPublicById(id: ObjectId) {
      return state.listing._id.equals(id) &&
        state.listing.status === "active" &&
        !state.listing.orderReservationId
        ? state.listing
        : null;
    },
    async addReviewRating() {
      return false;
    },
  } satisfies Pick<ListingRepository, "findById" | "findPublicById" | "addReviewRating">;
  const service = createReviewService(rootRepository, listings, runTransaction);

  return {
    service,
    get state() {
      return state;
    },
    get indexCalls() {
      return indexCalls;
    },
  };
}

const validInput = {
  orderId: "",
  rating: 5,
  comment: "A clear and accurate description of the item.",
};

test("buyer can review their delivered order and listing aggregates update", async () => {
  const harness = createHarness(makeState({ averageRating: 4, reviewCount: 2 }));
  const buyer = createSession("buyer-1");

  const review = await harness.service.create(
    { ...validInput, orderId: harness.state.order._id.toHexString() },
    buyer,
  );

  assert.equal(review.rating, 5);
  assert.equal(review.reviewerName, "Verified Reviewer");
  assert.equal(harness.state.reviews.length, 1);
  assert.equal(harness.state.reviews[0]?.buyerId, buyer.user.id);
  assert.equal(harness.state.reviews[0]?.sellerId, "seller-1");
  assert.ok(harness.state.reviews[0]?.listingId.equals(harness.state.listing._id));
  assert.equal(harness.state.listing.reviewCount, 3);
  assert.equal(harness.state.listing.averageRating, 13 / 3);
  assert.equal(harness.indexCalls, 1);
  assert.equal("buyerId" in review, false);
  assert.equal("sellerId" in review, false);
  assert.equal("orderId" in review, false);
  assert.equal("email" in review, false);
});

test("review creation requires a buyer session, ownership, and a delivered order", async () => {
  const cases: Array<{
    state: State;
    buyer: AuthSession | null;
    status: number;
  }> = [
    { state: makeState(), buyer: null, status: 401 },
    {
      state: makeState(),
      buyer: createSession("seller-1", "seller"),
      status: 403,
    },
    {
      state: makeState({ buyerId: "another-buyer" }),
      buyer: createSession("buyer-1"),
      status: 404,
    },
    {
      state: makeState({ orderStatus: "confirmed" }),
      buyer: createSession("buyer-1"),
      status: 409,
    },
    {
      state: makeState({ sellerId: "buyer-1", listingSellerId: "buyer-1" }),
      buyer: createSession("buyer-1"),
      status: 403,
    },
    {
      state: makeState({ sellerId: "seller-1", listingSellerId: "other-seller" }),
      buyer: createSession("buyer-1"),
      status: 409,
    },
  ];

  for (const { state, buyer, status } of cases) {
    const harness = createHarness(state);
    const result = harness.service.create(
      { ...validInput, orderId: state.order._id.toHexString() },
      buyer,
    );
    await assert.rejects(
      result,
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === status,
    );
    assert.equal(harness.state.reviews.length, 0);
  }
});

test("strict review validation rejects forged ownership fields and invalid values", async () => {
  const harness = createHarness();
  const buyer = createSession("buyer-1");
  const orderId = harness.state.order._id.toHexString();

  for (const input of [
    { ...validInput, orderId, buyerId: "forged" },
    { ...validInput, orderId, sellerId: "forged" },
    { ...validInput, orderId, listingId: new ObjectId().toHexString() },
    { ...validInput, orderId, rating: 0 },
    { ...validInput, orderId, rating: 6 },
    { ...validInput, orderId, rating: 2.5 },
    { ...validInput, orderId, comment: " " },
    { ...validInput, orderId: "invalid-id" },
  ]) {
    await assert.rejects(
      harness.service.create(input, buyer),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
  assert.equal(harness.state.reviews.length, 0);
});

test("duplicate reviews and concurrent submissions allow only one review", async () => {
  const harness = createHarness();
  const buyer = createSession("buyer-1");
  const input = {
    ...validInput,
    orderId: harness.state.order._id.toHexString(),
  };
  const outcomes = await Promise.allSettled([
    harness.service.create(input, buyer),
    harness.service.create(input, buyer),
  ]);

  assert.equal(
    outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    1,
  );
  assert.equal(
    outcomes.filter((outcome) => outcome.status === "rejected").length,
    1,
  );
  const failed = outcomes.find((outcome) => outcome.status === "rejected");
  assert.ok(failed && failed.status === "rejected");
  assert.ok(failed.reason instanceof HttpError);
  assert.equal(failed.reason.statusCode, 409);
  assert.equal(harness.state.reviews.length, 1);
  assert.equal(harness.state.listing.reviewCount, 1);
});

test("review insert rolls back when listing aggregate update fails", async () => {
  const harness = createHarness(makeState(), { failAggregate: true });

  await assert.rejects(
    harness.service.create(
      { ...validInput, orderId: harness.state.order._id.toHexString() },
      createSession("buyer-1"),
    ),
    /aggregate update failed/,
  );
  assert.equal(harness.state.reviews.length, 0);
  assert.equal(harness.state.listing.reviewCount, undefined);
  assert.equal(harness.state.listing.averageRating, undefined);
});

test("public review listing validates IDs and pagination and excludes private fields", async () => {
  const initial = makeState({ listingStatus: "sold" });
  const review: ReviewRecord = {
    _id: new ObjectId(),
    orderId: initial.order._id,
    listingId: initial.listing._id,
    buyerId: "private-buyer",
    sellerId: "private-seller",
    reviewerName: "Public Name",
    rating: 4,
    comment: "A good item.",
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
    updatedAt: new Date("2026-02-01T00:00:00.000Z"),
  };
  initial.reviews.push(review);
  const harness = createHarness(initial);
  const page = await harness.service.listByListing(
    initial.listing._id.toHexString(),
    { page: "1", pageSize: "1" },
  );

  assert.deepEqual(page, {
    items: [
      {
        _id: review._id,
        rating: 4,
        comment: "A good item.",
        reviewerName: "Public Name",
        createdAt: review.createdAt,
      },
    ],
    page: 1,
    pageSize: 1,
    totalItems: 1,
    totalPages: 1,
  });
  await assert.rejects(
    harness.service.listByListing("bad-id", {}),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.listByListing(initial.listing._id.toHexString(), {
      pageSize: "101",
    }),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  const privateListing = createHarness(makeState({ listingStatus: "draft" }));
  await assert.rejects(
    privateListing.service.listByListing(
      privateListing.state.listing._id.toHexString(),
      {},
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );

  const reservedState = makeState({ listingStatus: "active" });
  reservedState.listing.orderReservationId = new ObjectId();
  const reservedListing = createHarness(reservedState);
  await assert.rejects(
    reservedListing.service.listByListing(
      reservedState.listing._id.toHexString(),
      {},
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
});
