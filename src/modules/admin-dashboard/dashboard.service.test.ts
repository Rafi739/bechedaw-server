import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import { createDashboardAnalyticsService } from "./dashboard.service.js";
import type {
  DashboardAnalyticsRepository,
  DashboardDateRange,
} from "./dashboard.repository.js";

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
      name: "Test Admin",
      email: "private@example.test",
      emailVerified: true,
      role,
    },
  };
}

function createRepository(
  overrides: Partial<DashboardAnalyticsRepository> = {},
): DashboardAnalyticsRepository {
  return {
    async ensureIndexes() {},
    async getUserCounts() {
      return { total: 0, buyers: 0, sellers: 0, admins: 0 };
    },
    async getPendingSellerApplicationCount() {
      return 0;
    },
    async getListingStatusCounts() {
      return [];
    },
    async getListingDailyCounts() {
      return [];
    },
    async getOrderStatusCounts() {
      return [];
    },
    async getOrderDailyCounts() {
      return [];
    },
    async getReviewStatistics() {
      return { total: 0, averageRating: 0 };
    },
    async getPaymentStatistics() {
      return { total: 0, pending: 0, successful: 0, successfulAmount: 0 };
    },
    async getSuccessfulPaymentDailyTotals() {
      return [];
    },
    ...overrides,
  };
}

test("admin overview aggregates status counts, verified payments, and fills all seven UTC dates", async () => {
  const ranges: DashboardDateRange[] = [];
  let indexCalls = 0;
  const repository = createRepository({
    async ensureIndexes() {
      indexCalls += 1;
    },
    async getUserCounts() {
      return { total: 11, buyers: 7, sellers: 3, admins: 1 };
    },
    async getPendingSellerApplicationCount() {
      return 2;
    },
    async getListingStatusCounts() {
      return [
        { status: "draft", count: 4 },
        { status: "active", count: 6 },
        { status: "rejected", count: 1 },
        { status: "sold", count: 3 },
        { status: "archived", count: 2 },
        { status: "legacy", count: 1 },
      ];
    },
    async getListingDailyCounts(range) {
      ranges.push(range);
      return [{ date: "2026-12-17", count: 2 }];
    },
    async getOrderStatusCounts() {
      return [
        { status: "pending", count: 2 },
        { status: "confirmed", count: 1 },
        { status: "delivered", count: 3 },
        { status: "cancelled", count: 2 },
        { status: "rejected", count: 1 },
      ];
    },
    async getOrderDailyCounts(range) {
      ranges.push(range);
      return [{ date: "2026-12-16", count: 3 }];
    },
    async getReviewStatistics() {
      return { total: 5, averageRating: 4.2 };
    },
    async getPaymentStatistics() {
      return {
        total: 10,
        pending: 2,
        successful: 4,
        successfulAmount: 1275.5,
      };
    },
    async getSuccessfulPaymentDailyTotals(range) {
      ranges.push(range);
      return [{ date: "2026-12-17", count: 2, amount: 800.5 }];
    },
  });
  const now = new Date("2026-12-17T12:14:11.840Z");
  const service = createDashboardAnalyticsService(repository, () => now);
  const result = await service.getOverview(createSession("admin-id", "admin"));

  assert.equal(result.generatedAt, now);
  assert.deepEqual(result.users, {
    total: 11,
    buyers: 7,
    sellers: 3,
    admins: 1,
  });
  assert.deepEqual(result.sellerApplications, { pending: 2 });
  assert.deepEqual(result.listings, {
    total: 17,
    pendingModeration: 4,
    draft: 4,
    active: 6,
    rejected: 1,
    sold: 3,
    archived: 2,
  });
  assert.deepEqual(result.orders, {
    total: 9,
    pending: 2,
    confirmed: 1,
    delivered: 3,
    cancelled: 2,
    rejected: 1,
  });
  assert.deepEqual(result.reviews, { total: 5, averageRating: 4.2 });
  assert.deepEqual(result.payments, {
    total: 10,
    successful: 4,
    pending: 2,
    successfulAmount: 1275.5,
    currency: "BDT",
  });
  assert.deepEqual(result.daily.orders, [
    { date: "2026-12-11", count: 0 },
    { date: "2026-12-12", count: 0 },
    { date: "2026-12-13", count: 0 },
    { date: "2026-12-14", count: 0 },
    { date: "2026-12-15", count: 0 },
    { date: "2026-12-16", count: 3 },
    { date: "2026-12-17", count: 0 },
  ]);
  assert.deepEqual(result.daily.listings, [
    { date: "2026-12-11", count: 0 },
    { date: "2026-12-12", count: 0 },
    { date: "2026-12-13", count: 0 },
    { date: "2026-12-14", count: 0 },
    { date: "2026-12-15", count: 0 },
    { date: "2026-12-16", count: 0 },
    { date: "2026-12-17", count: 2 },
  ]);
  assert.deepEqual(result.daily.successfulPayments, [
    { date: "2026-12-11", count: 0, amount: 0 },
    { date: "2026-12-12", count: 0, amount: 0 },
    { date: "2026-12-13", count: 0, amount: 0 },
    { date: "2026-12-14", count: 0, amount: 0 },
    { date: "2026-12-15", count: 0, amount: 0 },
    { date: "2026-12-16", count: 0, amount: 0 },
    { date: "2026-12-17", count: 2, amount: 800.5 },
  ]);
  assert.equal(ranges.length, 3);
  for (const range of ranges) {
    assert.equal(range.start.toISOString(), "2026-12-11T00:00:00.000Z");
    assert.equal(
      range.endExclusive.toISOString(),
      "2026-12-18T00:00:00.000Z",
    );
  }
  assert.equal(indexCalls, 1);
});

test("empty collections return zero summaries and seven empty date buckets", async () => {
  const service = createDashboardAnalyticsService(
    createRepository(),
    () => new Date("2026-12-17T12:00:00.000Z"),
  );
  const overview = await service.getOverview(createSession("admin-id", "admin"));

  assert.equal(overview.users.total, 0);
  assert.equal(overview.sellerApplications.pending, 0);
  assert.equal(overview.listings.total, 0);
  assert.equal(overview.orders.total, 0);
  assert.deepEqual(overview.reviews, { total: 0, averageRating: 0 });
  assert.deepEqual(overview.payments, {
    total: 0,
    successful: 0,
    pending: 0,
    successfulAmount: 0,
    currency: "BDT",
  });
  assert.equal(overview.daily.orders.length, 7);
  assert.equal(overview.daily.successfulPayments.length, 7);
  assert.equal(overview.daily.listings.length, 7);
  assert.ok(
    overview.daily.successfulPayments.every(
      (entry) => entry.count === 0 && entry.amount === 0,
    ),
  );
});

test("only authenticated admins can request dashboard analytics", async () => {
  const repository = createRepository();
  const service = createDashboardAnalyticsService(repository);

  await assert.rejects(
    service.getOverview(null),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 401,
  );
  for (const role of ["buyer", "seller"] as const) {
    await assert.rejects(
      service.getOverview(createSession(`${role}-id`, role)),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 403,
    );
  }
});

test("dashboard service propagates aggregation failures for centralized error handling", async () => {
  const databaseError = new Error("private MongoDB connection detail");
  const service = createDashboardAnalyticsService(
    createRepository({
      async getPaymentStatistics() {
        throw databaseError;
      },
    }),
  );

  await assert.rejects(
    service.getOverview(createSession("admin-id", "admin")),
    (error: unknown) => error === databaseError,
  );
});
