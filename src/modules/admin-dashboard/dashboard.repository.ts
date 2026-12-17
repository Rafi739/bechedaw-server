import type {
  CreateIndexesOptions,
  Db,
  Document,
  IndexSpecification,
} from "mongodb";
import { BETTER_AUTH_USER_COLLECTION } from "../seller-application/seller-role.repository.js";

export interface DashboardDateRange {
  start: Date;
  endExclusive: Date;
}

export interface DashboardAggregateCursor<T extends Document> {
  toArray(): Promise<T[]>;
}

export interface DashboardCollectionPort {
  aggregate<T extends Document = Document>(
    pipeline: Document[],
  ): DashboardAggregateCursor<T>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface DashboardCollections {
  users: DashboardCollectionPort;
  sellerApplications: DashboardCollectionPort;
  listings: DashboardCollectionPort;
  orders: DashboardCollectionPort;
  reviews: DashboardCollectionPort;
  payments: DashboardCollectionPort;
}

export interface DashboardStatusCount {
  status: string;
  count: number;
}

export interface DashboardDailyCount {
  date: string;
  count: number;
}

export interface DashboardDailyPaymentTotal {
  date: string;
  count: number;
  amount: number;
}

export interface DashboardUserCounts {
  total: number;
  buyers: number;
  sellers: number;
  admins: number;
}

export interface DashboardReviewStatistics {
  total: number;
  averageRating: number;
}

export interface DashboardPaymentStatistics {
  total: number;
  pending: number;
  successful: number;
  successfulAmount: number;
}

export interface DashboardAnalyticsRepository {
  ensureIndexes(): Promise<void>;
  getUserCounts(): Promise<DashboardUserCounts>;
  getPendingSellerApplicationCount(): Promise<number>;
  getListingStatusCounts(): Promise<DashboardStatusCount[]>;
  getListingDailyCounts(
    range: DashboardDateRange,
  ): Promise<DashboardDailyCount[]>;
  getOrderStatusCounts(): Promise<DashboardStatusCount[]>;
  getOrderDailyCounts(
    range: DashboardDateRange,
  ): Promise<DashboardDailyCount[]>;
  getReviewStatistics(): Promise<DashboardReviewStatistics>;
  getPaymentStatistics(): Promise<DashboardPaymentStatistics>;
  getSuccessfulPaymentDailyTotals(
    range: DashboardDateRange,
  ): Promise<DashboardDailyPaymentTotal[]>;
}

interface UserCountsRow extends Document {
  total: number;
  buyers: number;
  sellers: number;
  admins: number;
}

interface CountRow extends Document {
  count: number;
}

interface StatusCountRow extends Document {
  _id: string | null;
  count: number;
}

interface DailyCountRow extends Document {
  _id: string;
  count: number;
}

interface ReviewStatisticsRow extends Document {
  total: number;
  averageRating: number | null;
}

interface PaymentStatisticsRow extends Document {
  total: number;
  pending: number;
  successful: number;
  successfulAmount: number;
}

interface DailyPaymentRow extends Document {
  _id: string;
  count: number;
  amount: number;
}

const dateIndexes = [
  {
    collection: "listings",
    index: { createdAt: 1 },
    options: { name: "dashboard_listings_created_at" },
  },
  {
    collection: "orders",
    index: { createdAt: 1 },
    options: { name: "dashboard_orders_created_at" },
  },
  {
    collection: "payments",
    index: { status: 1, verifiedAt: 1 },
    options: { name: "dashboard_payments_status_verified_at" },
  },
] as const satisfies readonly {
  collection: "listings" | "orders" | "payments";
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

function mapStatusCounts(rows: StatusCountRow[]): DashboardStatusCount[] {
  return rows.map((row) => ({
    status: row._id ?? "unknown",
    count: row.count,
  }));
}

function dailyCountsPipeline(
  field: "createdAt" | "verifiedAt",
  range: DashboardDateRange,
  extraMatch: Document = {},
): Document[] {
  return [
    {
      $match: {
        ...extraMatch,
        [field]: {
          $gte: range.start,
          $lt: range.endExclusive,
          ...(field === "verifiedAt" ? { $type: "date" } : {}),
        },
      },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: "%Y-%m-%d",
            date: `$${field}`,
            timezone: "UTC",
          },
        },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ];
}

export function createDashboardAnalyticsRepository(
  collections: DashboardCollections,
): DashboardAnalyticsRepository {
  return {
    async ensureIndexes(): Promise<void> {
      await Promise.all(
        dateIndexes.map(({ collection, index, options }) =>
          collections[collection].createIndex(index, options),
        ),
      );
    },

    async getUserCounts(): Promise<DashboardUserCounts> {
      const [row] = await collections.users
        .aggregate<UserCountsRow>([
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              buyers: {
                $sum: { $cond: [{ $eq: ["$role", "buyer"] }, 1, 0] },
              },
              sellers: {
                $sum: { $cond: [{ $eq: ["$role", "seller"] }, 1, 0] },
              },
              admins: {
                $sum: { $cond: [{ $eq: ["$role", "admin"] }, 1, 0] },
              },
            },
          },
        ])
        .toArray();

      return row
        ? {
            total: row.total,
            buyers: row.buyers,
            sellers: row.sellers,
            admins: row.admins,
          }
        : { total: 0, buyers: 0, sellers: 0, admins: 0 };
    },

    async getPendingSellerApplicationCount(): Promise<number> {
      const [row] = await collections.sellerApplications
        .aggregate<CountRow>([
          { $match: { status: "pending" } },
          { $count: "count" },
        ])
        .toArray();
      return row?.count ?? 0;
    },

    async getListingStatusCounts(): Promise<DashboardStatusCount[]> {
      const rows = await collections.listings
        .aggregate<StatusCountRow>([
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
        .toArray();
      return mapStatusCounts(rows);
    },

    async getListingDailyCounts(range): Promise<DashboardDailyCount[]> {
      const rows = await collections.listings
        .aggregate<DailyCountRow>(
          dailyCountsPipeline("createdAt", range),
        )
        .toArray();
      return rows.map((row) => ({ date: row._id, count: row.count }));
    },

    async getOrderStatusCounts(): Promise<DashboardStatusCount[]> {
      const rows = await collections.orders
        .aggregate<StatusCountRow>([
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
        .toArray();
      return mapStatusCounts(rows);
    },

    async getOrderDailyCounts(range): Promise<DashboardDailyCount[]> {
      const rows = await collections.orders
        .aggregate<DailyCountRow>(
          dailyCountsPipeline("createdAt", range),
        )
        .toArray();
      return rows.map((row) => ({ date: row._id, count: row.count }));
    },

    async getReviewStatistics(): Promise<DashboardReviewStatistics> {
      const [row] = await collections.reviews
        .aggregate<ReviewStatisticsRow>([
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              averageRating: { $avg: "$rating" },
            },
          },
        ])
        .toArray();

      return {
        total: row?.total ?? 0,
        averageRating: row?.averageRating ?? 0,
      };
    },

    async getPaymentStatistics(): Promise<DashboardPaymentStatistics> {
      const verifiedSuccessExpression = {
        $and: [
          { $eq: ["$status", "succeeded"] },
          { $eq: [{ $type: "$verifiedAt" }, "date"] },
        ],
      };
      const [row] = await collections.payments
        .aggregate<PaymentStatisticsRow>([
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
        ])
        .toArray();

      return {
        total: row?.total ?? 0,
        pending: row?.pending ?? 0,
        successful: row?.successful ?? 0,
        successfulAmount: row?.successfulAmount ?? 0,
      };
    },

    async getSuccessfulPaymentDailyTotals(
      range,
    ): Promise<DashboardDailyPaymentTotal[]> {
      const rows = await collections.payments
        .aggregate<DailyPaymentRow>([
          {
            $match: {
              status: "succeeded",
              verifiedAt: {
                $gte: range.start,
                $lt: range.endExclusive,
                $type: "date",
              },
            },
          },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: "%Y-%m-%d",
                  date: "$verifiedAt",
                  timezone: "UTC",
                },
              },
              count: { $sum: 1 },
              amount: { $sum: { $ifNull: ["$amount", 0] } },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();
      return rows.map((row) => ({
        date: row._id,
        count: row.count,
        amount: row.amount,
      }));
    },
  };
}

export function createDatabaseDashboardAnalyticsRepository(
  database: Db,
): DashboardAnalyticsRepository {
  return createDashboardAnalyticsRepository({
    users: database.collection(BETTER_AUTH_USER_COLLECTION),
    sellerApplications: database.collection("sellerApplications"),
    listings: database.collection("listings"),
    orders: database.collection("orders"),
    reviews: database.collection("reviews"),
    payments: database.collection("payments"),
  });
}
