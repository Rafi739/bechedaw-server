import assert from "node:assert/strict";
import { MongoServerError, ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { ListingRecord } from "./listing.model.js";
import type { ListingRepository } from "./listing.repository.js";
import {
  createListingService,
  type ListingDeletionTransactionRunner,
} from "./listing.service.js";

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
    async findOwnedById() {
      return null;
    },
    async findModerationById() {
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
    async listBySeller(_sellerId, input) {
      return {
        items: [],
        page: input.page,
        pageSize: input.pageSize,
        totalItems: 0,
        totalPages: 0,
      };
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
    async reserveForOrder() {
      return false;
    },
    async releaseOrderReservation() {
      return false;
    },
    async sellReservedListing() {
      return false;
    },
    async addReviewRating() {
      return false;
    },
    async reviewDraftById() {
      return false;
    },
    async ensureIndexes() {},
    ...overrides,
  };
}

function createService(
  repository: ListingRepository,
  options: {
    hasOrderHistory?: boolean;
    hasReviewHistory?: boolean;
    runDeletionTransaction?: ListingDeletionTransactionRunner;
  } = {},
) {
  const runDeletionTransaction =
    options.runDeletionTransaction ??
    (async (operation) =>
      operation({
        listings: repository,
        orders: {
          async hasHistoryForListing() {
            return options.hasOrderHistory ?? false;
          },
        },
        reviews: {
          async hasHistoryForListing() {
            return options.hasReviewHistory ?? false;
          },
        },
      }));

  return createListingService(repository, runDeletionTransaction);
}

function createModerationHarness(initialStatus: ListingRecord["status"] = "draft") {
  let listing = makeRecord({ status: initialStatus });
  const repository = createRepository({
    async findById(id) {
      return listing._id.equals(id) ? listing : null;
    },
    async findModerationById(id) {
      return listing._id.equals(id) && listing.status === "draft"
        ? listing
        : null;
    },
    async listModerationQueue(input) {
      const items = listing.status === "draft" ? [listing] : [];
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
    async listPublic(input) {
      const items = listing.status === "active" ? [listing] : [];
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
    async reviewDraftById(id, update) {
      if (!listing._id.equals(id) || listing.status !== "draft") {
        return false;
      }

      listing = {
        ...listing,
        ...update,
        updatedAt: update.reviewedAt,
      };
      return true;
    },
  });

  return {
    repository,
    service: createService(repository),
    get listing() {
      return listing;
    },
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
  const service = createService(repository);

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
  const service = createService(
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

  const missing = createService(createRepository());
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
  const service = createService(repository);

  const result = await service.create(validListing, seller);
  assert.equal(result, createdListing);
  assert.equal(createdInput?.sellerId, seller.user.id);
  assert.equal(createdInput?.status, "draft");
  assert.equal(indexCalls, 1);
});

test("seller creation rejects client-supplied identity and moderation status", async () => {
  let createCalls = 0;
  let indexCalls = 0;
  const service = createService(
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
  const service = createService(createRepository());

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
  const service = createService(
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
    { reviewedBy: "forged-admin" },
    { reviewedAt: new Date() },
    { rejectionReason: "forged moderation metadata" },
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
  const service = createService(createRepository());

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

test("seller cannot delete sold or reserved listings", async () => {
  const seller = createSession("verified-seller-id", "seller");

  for (const listing of [
    makeRecord({ status: "sold" }),
    makeRecord({ status: "active", orderReservationId: new ObjectId() }),
  ]) {
    let deleteCalls = 0;
    const service = createService(
      createRepository({
        async findById() {
          return listing;
        },
        async deleteOwnedById() {
          deleteCalls += 1;
          return true;
        },
      }),
    );

    await assert.rejects(
      service.delete(listing._id.toHexString(), seller),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 409,
    );
    assert.equal(deleteCalls, 0);
  }
});

test("seller cannot delete listings with order or review history", async () => {
  const seller = createSession("verified-seller-id", "seller");
  const listing = makeRecord({ status: "active" });

  for (const history of [
    { hasOrderHistory: true },
    { hasReviewHistory: true },
  ]) {
    let deleteCalls = 0;
    const service = createService(
      createRepository({
        async findById() {
          return listing;
        },
        async deleteOwnedById() {
          deleteCalls += 1;
          return true;
        },
      }),
      history,
    );

    await assert.rejects(
      service.delete(listing._id.toHexString(), seller),
      (error: unknown) =>
        error instanceof HttpError &&
        error.statusCode === 409 &&
        error.message === "Listing cannot be deleted",
    );
    assert.equal(deleteCalls, 0);
  }
});

test("seller can delete an eligible listing while preserving ownership checks", async () => {
  const seller = createSession("verified-seller-id", "seller");
  const listing = makeRecord({ status: "active" });
  let actualId: ObjectId | undefined;
  let actualSellerId: string | undefined;
  const service = createService(
    createRepository({
      async findById() {
        return listing;
      },
      async deleteOwnedById(id, sellerId) {
        actualId = id;
        actualSellerId = sellerId;
        return true;
      },
    }),
  );

  await service.delete(listing._id.toHexString(), seller);

  assert.equal(actualId?.toHexString(), listing._id.toHexString());
  assert.equal(actualSellerId, seller.user.id);
});

test("concurrent listing deletion and review creation cannot erase history", async () => {
  const seller = createSession("verified-seller-id", "seller");

  async function compete(
    historyStartsFirst: boolean,
  ): Promise<{ deleteResult: "deleted" | number; historyCreated: boolean }> {
    let listing: ListingRecord | null = makeRecord({ status: "active" });
    let reviewHistoryExists = false;
    let transactionTail: Promise<void> = Promise.resolve();
    let deletionRunnerEnteredResolve: () => void = () => {};
    const deletionRunnerEntered = new Promise<void>((resolve) => {
      deletionRunnerEnteredResolve = resolve;
    });

    async function serialize<T>(operation: () => Promise<T>): Promise<T> {
      const previous = transactionTail;
      let release: () => void = () => {};
      transactionTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    }

    const repository = createRepository({
      async findById(id) {
        return listing?._id.equals(id) ? listing : null;
      },
      async deleteOwnedById(id, sellerId) {
        if (
          !listing ||
          !listing._id.equals(id) ||
          listing.sellerId !== sellerId ||
          listing.status === "sold" ||
          listing.orderReservationId !== undefined
        ) {
          return false;
        }
        listing = null;
        return true;
      },
    });
    const runDeletionTransaction: ListingDeletionTransactionRunner = (
      operation,
    ) => {
      deletionRunnerEnteredResolve();
      return serialize(() =>
        operation({
          listings: repository,
          orders: {
            async hasHistoryForListing() {
              return false;
            },
          },
          reviews: {
            async hasHistoryForListing() {
              return reviewHistoryExists;
            },
          },
        }),
      );
    };
    const service = createService(repository, { runDeletionTransaction });
    const listingId = listing?._id.toHexString();
    assert.ok(listingId);
    const attemptDeletion = () =>
      service.delete(listingId, seller).then(
        () => "deleted" as const,
        (error: unknown) => {
          if (error instanceof HttpError) return error.statusCode;
          throw error;
        },
      );
    const createReview = () =>
      serialize(async () => {
        if (!listing) return false;
        reviewHistoryExists = true;
        listing = { ...listing, reviewCount: 1 };
        return true;
      });
    let deleteResult: "deleted" | number;
    let historyCreated: boolean;

    if (historyStartsFirst) {
      const history = createReview();
      const deletion = attemptDeletion();
      [historyCreated, deleteResult] = await Promise.all([history, deletion]);
    } else {
      const deletion = attemptDeletion();
      await deletionRunnerEntered;
      const history = createReview();
      [deleteResult, historyCreated] = await Promise.all([deletion, history]);
    }

    return { deleteResult, historyCreated };
  }

  const reviewWins = await compete(true);
  assert.equal(reviewWins.historyCreated, true);
  assert.equal(reviewWins.deleteResult, 409);

  const deletionWins = await compete(false);
  assert.equal(deletionWins.deleteResult, "deleted");
  assert.equal(deletionWins.historyCreated, false);
});

test("seller deletion maps exhausted MongoDB transaction conflicts to HTTP 409", async () => {
  const seller = createSession("verified-seller-id", "seller");
  const listing = makeRecord({ status: "active" });
  const conflict = new MongoServerError({
    message: "transaction write conflict",
    code: 112,
  });
  const runDeletionTransaction: ListingDeletionTransactionRunner = async () => {
    throw conflict;
  };
  const service = createService(
    createRepository({
      async findById() {
        return listing;
      },
    }),
    { runDeletionTransaction },
  );

  await assert.rejects(
    service.delete(listing._id.toHexString(), seller),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === "Listing cannot be deleted",
  );
});

test("duplicate listing slugs return conflict and index failures block writes", async () => {
  const duplicateError = new MongoServerError({
    message: "duplicate slug",
    code: 11000,
    keyPattern: { slug: 1 },
  });
  const seller = createSession("verified-seller-id", "seller");
  const duplicateService = createService(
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
  const indexService = createService(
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

test("admins can list and inspect only draft listings awaiting moderation", async () => {
  const harness = createModerationHarness();
  const admin = createSession("verified-admin-id", "admin");

  const page = await harness.service.listModerationQueue(
    { page: "1", pageSize: "5" },
    admin,
  );
  assert.deepEqual(page.items, [harness.listing]);
  assert.equal(page.totalItems, 1);

  assert.equal(
    await harness.service.getModerationDetail(
      harness.listing._id.toHexString(),
      admin,
    ),
    harness.listing,
  );

  const invalidQueue = createModerationHarness("rejected");
  assert.equal(
    (await invalidQueue.service.listModerationQueue({}, admin)).totalItems,
    0,
  );
  await assert.rejects(
    invalidQueue.service.getModerationDetail(
      invalidQueue.listing._id.toHexString(),
      admin,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
});

test("admin approval activates a draft and makes it visible through public reads", async () => {
  const harness = createModerationHarness();
  const admin = createSession("verified-admin-id", "admin");
  const id = harness.listing._id.toHexString();

  const approved = await harness.service.approveModeration(id, undefined, admin);
  assert.equal(approved.status, "active");
  assert.equal(approved.reviewedBy, admin.user.id);
  assert.ok(approved.reviewedAt instanceof Date);
  assert.equal(approved.rejectionReason, undefined);

  const publicPage = await harness.service.listPublic({});
  assert.deepEqual(publicPage.items, [approved]);
});

test("admin rejection requires a reason and rejected listings stay private", async () => {
  const harness = createModerationHarness();
  const admin = createSession("verified-admin-id", "admin");
  const id = harness.listing._id.toHexString();
  const validReason =
    "The listing does not provide enough information about the item.";

  for (const input of [
    { rejectionReason: "" },
    { rejectionReason: "Too short" },
    { rejectionReason: validReason, reviewedBy: "forged-admin" },
    { rejectionReason: validReason, status: "active" },
  ]) {
    await assert.rejects(
      harness.service.rejectModeration(id, input, admin),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }

  const rejected = await harness.service.rejectModeration(
    id,
    { rejectionReason: validReason },
    admin,
  );
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.reviewedBy, admin.user.id);
  assert.ok(rejected.reviewedAt instanceof Date);
  assert.equal(rejected.rejectionReason, validReason);

  const publicPage = await harness.service.listPublic({});
  assert.deepEqual(publicPage.items, []);
});

test("only authenticated admins can use moderation services", async () => {
  const harness = createModerationHarness();
  const id = harness.listing._id.toHexString();
  const rejection = {
    rejectionReason:
      "The listing does not provide enough information about the item.",
  };

  for (const session of [
    null,
    createSession("buyer-user-id", "buyer"),
    createSession("seller-user-id", "seller"),
  ]) {
    const expectedStatus = session ? 403 : 401;
    await assert.rejects(
      harness.service.listModerationQueue({}, session),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
    await assert.rejects(
      harness.service.getModerationDetail(id, session),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
    await assert.rejects(
      harness.service.approveModeration(id, {}, session),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
    await assert.rejects(
      harness.service.rejectModeration(id, rejection, session),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
  }
});

test("non-draft and already-reviewed listings cannot be approved or rejected", async () => {
  const admin = createSession("verified-admin-id", "admin");
  const rejection = {
    rejectionReason:
      "The listing does not provide enough information about the item.",
  };

  for (const status of [
    "active",
    "rejected",
    "sold",
    "archived",
  ] as const) {
    const harness = createModerationHarness(status);
    const id = harness.listing._id.toHexString();
    await assert.rejects(
      harness.service.approveModeration(id, undefined, admin),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 409,
    );
    await assert.rejects(
      harness.service.rejectModeration(id, rejection, admin),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 409,
    );
  }
});

test("concurrent moderation decisions have exactly one winner", async () => {
  const harness = createModerationHarness();
  const admin = createSession("verified-admin-id", "admin");
  const id = harness.listing._id.toHexString();
  const outcomes = await Promise.allSettled([
    harness.service.approveModeration(id, undefined, admin),
    harness.service.rejectModeration(
      id,
      {
        rejectionReason:
          "The listing does not provide enough information about the item.",
      },
      admin,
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
  assert.notEqual(harness.listing.status, "draft");
});

test("moderation rejects invalid IDs and forged decision metadata before writes", async () => {
  let reviewCalls = 0;
  const service = createService(
    createRepository({
      async reviewDraftById() {
        reviewCalls += 1;
        return true;
      },
    }),
  );
  const admin = createSession("verified-admin-id", "admin");

  await assert.rejects(
    service.getModerationDetail("invalid-id", admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    service.approveModeration("invalid-id", {}, admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    service.rejectModeration(
      new ObjectId().toHexString(),
      {
        rejectionReason:
          "The listing does not provide enough information about the item.",
        reviewedBy: "forged-admin-id",
      },
      admin,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    service.approveModeration(
      new ObjectId().toHexString(),
      { reviewedBy: "forged-admin-id" },
      admin,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );

  assert.equal(reviewCalls, 0);
});


for (const status of ["draft", "active"] as const) {
  test(`seller can retrieve their own ${status} listing`, async () => {
    const listing = makeRecord({ status });
    let queriedId: ObjectId | undefined;
    let queriedSellerId: string | undefined;

    const repository = createRepository({
      async findOwnedById(id, sellerId) {
        queriedId = id;
        queriedSellerId = sellerId;
        return listing;
      },
    });

    const service = createService(repository);
    const seller = createSession("verified-seller-id", "seller");

    const result = await service.getMineById(
      listing._id.toHexString(),
      seller,
    );

    assert.equal(result, listing);
    assert.ok(queriedId?.equals(listing._id));
    assert.equal(queriedSellerId, seller.user.id);
  });
}

test("seller cannot retrieve another seller's or non-editable listing", async () => {
  const repository = createRepository({
    async findOwnedById() {
      return null;
    },
  });

  const service = createService(repository);
  const seller = createSession("verified-seller-id", "seller");

  await assert.rejects(
    service.getMineById(new ObjectId().toHexString(), seller),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
});

test("getMineById rejects unauthenticated users", async () => {
  const service = createService(createRepository());

  await assert.rejects(
    service.getMineById(new ObjectId().toHexString(), null),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 401,
  );
});

test("getMineById rejects users without the seller role", async () => {
  const service = createService(createRepository());
  const buyer = createSession("verified-buyer-id", "buyer");

  await assert.rejects(
    service.getMineById(new ObjectId().toHexString(), buyer),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
});

test("getMineById rejects invalid listing IDs", async () => {
  const service = createService(createRepository());
  const seller = createSession("verified-seller-id", "seller");

  await assert.rejects(
    service.getMineById("invalid-id", seller),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
});
