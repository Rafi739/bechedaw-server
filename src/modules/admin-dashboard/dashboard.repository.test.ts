import assert from "node:assert/strict";
import type {
  CreateIndexesOptions,
  Document,
  IndexSpecification,
} from "mongodb";
import { test } from "node:test";
import {
  createDashboardAnalyticsRepository,
  type DashboardAggregateCursor,
  type DashboardCollectionPort,
  type DashboardCollections,
} from "./dashboard.repository.js";

type AggregateCall = {
  collection: string;
  pipeline: Document[];
};

type IndexCall = {
  collection: string;
  index: IndexSpecification;
  options: CreateIndexesOptions | undefined;
};

function createCollections(
  aggregateCalls: AggregateCall[],
  indexCalls: IndexCall[],
): DashboardCollections {
  function makeCollection(collection: string): DashboardCollectionPort {
    return {
      aggregate<T extends Document = Document>(
        pipeline: Document[],
      ): DashboardAggregateCursor<T> {
        aggregateCalls.push({ collection, pipeline });
        return {
          async toArray(): Promise<T[]> {
            return [];
          },
        };
      },
      async createIndex(index, options) {
        indexCalls.push({ collection, index, options });
        return options?.name ?? "index";
      },
    };
  }

  return {
    users: makeCollection("users"),
    sellerApplications: makeCollection("sellerApplications"),
    listings: makeCollection("listings"),
    orders: makeCollection("orders"),
    reviews: makeCollection("reviews"),
    payments: makeCollection("payments"),
  };
}

test("dashboard repository aggregates empty collections as zero without fetching documents", async () => {
  const aggregateCalls: AggregateCall[] = [];
  const indexCalls: IndexCall[] = [];
  const repository = createDashboardAnalyticsRepository(
    createCollections(aggregateCalls, indexCalls),
  );
  const range = {
    start: new Date("2026-12-11T00:00:00.000Z"),
    endExclusive: new Date("2026-12-18T00:00:00.000Z"),
  };

  assert.deepEqual(await repository.getUserCounts(), {
    total: 0,
    buyers: 0,
    sellers: 0,
    admins: 0,
  });
  assert.equal(await repository.getPendingSellerApplicationCount(), 0);
  assert.deepEqual(await repository.getListingStatusCounts(), []);
  assert.deepEqual(await repository.getListingDailyCounts(range), []);
  assert.deepEqual(await repository.getOrderStatusCounts(), []);
  assert.deepEqual(await repository.getOrderDailyCounts(range), []);
  assert.deepEqual(await repository.getReviewStatistics(), {
    total: 0,
    averageRating: 0,
  });
  assert.deepEqual(await repository.getPaymentStatistics(), {
    total: 0,
    pending: 0,
    successful: 0,
    successfulAmount: 0,
  });
  assert.deepEqual(
    await repository.getSuccessfulPaymentDailyTotals(range),
    [],
  );
  assert.ok(aggregateCalls.length >= 9);
  assert.equal(aggregateCalls.some((call) => call.pipeline.length === 0), false);
});

test("payment pipelines count only verified successes and group daily totals by verification date", async () => {
  const aggregateCalls: AggregateCall[] = [];
  const repository = createDashboardAnalyticsRepository(
    createCollections(aggregateCalls, []),
  );
  const range = {
    start: new Date("2026-12-11T00:00:00.000Z"),
    endExclusive: new Date("2026-12-18T00:00:00.000Z"),
  };

  await repository.getPaymentStatistics();
  await repository.getSuccessfulPaymentDailyTotals(range);

  const paymentStatisticsPipeline = aggregateCalls.find(
    (call) =>
      call.collection === "payments" &&
      call.pipeline[0] !== undefined &&
      "$group" in call.pipeline[0],
  )?.pipeline;
  const dailyPaymentsPipeline = aggregateCalls.find(
    (call) =>
      call.collection === "payments" &&
      call.pipeline[0] !== undefined &&
      "$match" in call.pipeline[0],
  )?.pipeline;
  assert.ok(paymentStatisticsPipeline);
  assert.ok(dailyPaymentsPipeline);
  const verifiedSuccessExpression = {
    $and: [
      { $eq: ["$status", "succeeded"] },
      { $eq: [{ $type: "$verifiedAt" }, "date"] },
    ],
  };
  assert.deepEqual(paymentStatisticsPipeline, [
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        pending: {
          $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] },
        },
        successful: {
          $sum: { $cond: [verifiedSuccessExpression, 1, 0] },
        },
        successfulAmount: {
          $sum: {
            $cond: [
              verifiedSuccessExpression,
              { $ifNull: ["$amount", 0] },
              0,
            ],
          },
        },
      },
    },
  ]);
  assert.deepEqual(dailyPaymentsPipeline[0], {
    $match: {
      status: "succeeded",
      verifiedAt: {
        $gte: range.start,
        $lt: range.endExclusive,
        $type: "date",
      },
    },
  });
  assert.equal(
    JSON.stringify(dailyPaymentsPipeline).includes('"date":"$verifiedAt"'),
    true,
  );
});

test("dashboard date pipelines bound data scans to the supplied UTC range", async () => {
  const aggregateCalls: AggregateCall[] = [];
  const repository = createDashboardAnalyticsRepository(
    createCollections(aggregateCalls, []),
  );
  const range = {
    start: new Date("2026-12-11T00:00:00.000Z"),
    endExclusive: new Date("2026-12-18T00:00:00.000Z"),
  };

  await repository.getListingDailyCounts(range);
  await repository.getOrderDailyCounts(range);

  for (const collectionName of ["listings", "orders"]) {
    const pipeline = aggregateCalls.find(
      (call) => call.collection === collectionName,
    )?.pipeline;
    assert.ok(pipeline);
    assert.deepEqual(pipeline[0], {
      $match: {
        createdAt: { $gte: range.start, $lt: range.endExclusive },
      },
    });
    assert.equal(JSON.stringify(pipeline).includes('"timezone":"UTC"'), true);
  }
});

test("dashboard repository initializes only the supporting date indexes", async () => {
  const aggregateCalls: AggregateCall[] = [];
  const indexCalls: IndexCall[] = [];
  const repository = createDashboardAnalyticsRepository(
    createCollections(aggregateCalls, indexCalls),
  );

  await repository.ensureIndexes();

  assert.deepEqual(
    indexCalls.map(({ collection, index, options }) => ({
      collection,
      index,
      name: options?.name,
    })),
    [
      {
        collection: "listings",
        index: { createdAt: 1 },
        name: "dashboard_listings_created_at",
      },
      {
        collection: "orders",
        index: { createdAt: 1 },
        name: "dashboard_orders_created_at",
      },
      {
        collection: "payments",
        index: { status: 1, verifiedAt: 1 },
        name: "dashboard_payments_status_verified_at",
      },
    ],
  );
});
