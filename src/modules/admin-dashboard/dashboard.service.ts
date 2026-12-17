import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import type { LISTING_STATUSES } from "../listing/listing.model.js";
import type { ORDER_STATUSES } from "../order/order.model.js";
import { HttpError } from "../../utils/http-error.js";
import {
  createDatabaseDashboardAnalyticsRepository,
  type DashboardAnalyticsRepository,
  type DashboardDateRange,
  type DashboardDailyCount,
  type DashboardDailyPaymentTotal,
  type DashboardStatusCount,
} from "./dashboard.repository.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_WINDOW_DAYS = 7;

export interface DashboardOverview {
  generatedAt: Date;
  users: {
    total: number;
    buyers: number;
    sellers: number;
    admins: number;
  };
  sellerApplications: {
    pending: number;
  };
  listings: {
    total: number;
    pendingModeration: number;
    draft: number;
    active: number;
    rejected: number;
    sold: number;
    archived: number;
  };
  orders: {
    total: number;
    pending: number;
    confirmed: number;
    delivered: number;
    cancelled: number;
    rejected: number;
  };
  reviews: {
    total: number;
    averageRating: number;
  };
  payments: {
    total: number;
    successful: number;
    pending: number;
    successfulAmount: number;
    currency: "BDT";
  };
  daily: {
    orders: Array<{ date: string; count: number }>;
    successfulPayments: Array<{
      date: string;
      count: number;
      amount: number;
    }>;
    listings: Array<{ date: string; count: number }>;
  };
}

export interface DashboardAnalyticsService {
  getOverview(
    admin: AuthSession | null | undefined,
  ): Promise<DashboardOverview>;
}

function assertAdmin(
  admin: AuthSession | null | undefined,
): asserts admin is AuthSession {
  if (!admin || !admin.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }
  if (!isUserRole(admin.user.role) || admin.user.role !== "admin") {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function getLastSevenUtcDays(now: Date): {
  range: DashboardDateRange;
  dates: string[];
} {
  const todayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const start = new Date(todayUtc);
  start.setUTCDate(start.getUTCDate() - (DAILY_WINDOW_DAYS - 1));
  const endExclusive = new Date(todayUtc);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  const dates = Array.from({ length: DAILY_WINDOW_DAYS }, (_, index) =>
    new Date(start.getTime() + index * DAY_MS).toISOString().slice(0, 10),
  );
  return { range: { start, endExclusive }, dates };
}

function getCount(
  counts: DashboardStatusCount[],
  status: string,
): number {
  return counts.find((item) => item.status === status)?.count ?? 0;
}

function sumCounts(counts: DashboardStatusCount[]): number {
  return counts.reduce((total, item) => total + item.count, 0);
}

function fillDailyCounts(
  dates: string[],
  counts: DashboardDailyCount[],
): Array<{ date: string; count: number }> {
  const countsByDate = new Map(
    counts.map((item) => [item.date, item.count] as const),
  );
  return dates.map((date) => ({
    date,
    count: countsByDate.get(date) ?? 0,
  }));
}

function fillDailyPaymentTotals(
  dates: string[],
  totals: DashboardDailyPaymentTotal[],
): DashboardOverview["daily"]["successfulPayments"] {
  const totalsByDate = new Map(
    totals.map((item) => [item.date, item] as const),
  );
  return dates.map((date) => {
    const total = totalsByDate.get(date);
    return {
      date,
      count: total?.count ?? 0,
      amount: total?.amount ?? 0,
    };
  });
}

export function createDashboardAnalyticsService(
  repository: DashboardAnalyticsRepository,
  now: () => Date = () => new Date(),
): DashboardAnalyticsService {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (!indexInitialization) {
      indexInitialization = repository.ensureIndexes().catch(
        (error: unknown) => {
          indexInitialization = undefined;
          throw error;
        },
      );
    }
    return indexInitialization;
  }

  return {
    async getOverview(admin) {
      assertAdmin(admin);
      await ensureIndexesInitialized();

      const generatedAt = now();
      const { range, dates } = getLastSevenUtcDays(generatedAt);
      const [
        users,
        pendingSellerApplications,
        listingStatuses,
        dailyListings,
        orderStatuses,
        dailyOrders,
        reviews,
        payments,
        dailyPayments,
      ] = await Promise.all([
        repository.getUserCounts(),
        repository.getPendingSellerApplicationCount(),
        repository.getListingStatusCounts(),
        repository.getListingDailyCounts(range),
        repository.getOrderStatusCounts(),
        repository.getOrderDailyCounts(range),
        repository.getReviewStatistics(),
        repository.getPaymentStatistics(),
        repository.getSuccessfulPaymentDailyTotals(range),
      ]);

      const listingCount = (status: (typeof LISTING_STATUSES)[number]) =>
        getCount(listingStatuses, status);
      const orderCount = (status: (typeof ORDER_STATUSES)[number]) =>
        getCount(orderStatuses, status);

      return {
        generatedAt,
        users,
        sellerApplications: { pending: pendingSellerApplications },
        listings: {
          total: sumCounts(listingStatuses),
          pendingModeration: listingCount("draft"),
          draft: listingCount("draft"),
          active: listingCount("active"),
          rejected: listingCount("rejected"),
          sold: listingCount("sold"),
          archived: listingCount("archived"),
        },
        orders: {
          total: sumCounts(orderStatuses),
          pending: orderCount("pending"),
          confirmed: orderCount("confirmed"),
          delivered: orderCount("delivered"),
          cancelled: orderCount("cancelled"),
          rejected: orderCount("rejected"),
        },
        reviews,
        payments: {
          total: payments.total,
          successful: payments.successful,
          pending: payments.pending,
          successfulAmount: payments.successfulAmount,
          currency: "BDT",
        },
        daily: {
          orders: fillDailyCounts(dates, dailyOrders),
          successfulPayments: fillDailyPaymentTotals(dates, dailyPayments),
          listings: fillDailyCounts(dates, dailyListings),
        },
      };
    },
  };
}

type DashboardServiceInstance = ReturnType<
  typeof createDashboardAnalyticsService
>;

let dashboardServicePromise: Promise<DashboardServiceInstance> | undefined;

async function initializeDashboardService(): Promise<DashboardServiceInstance> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();
  return createDashboardAnalyticsService(
    createDatabaseDashboardAnalyticsRepository(database),
  );
}

export function getDashboardAnalyticsService(): Promise<DashboardServiceInstance> {
  if (!dashboardServicePromise) {
    dashboardServicePromise = initializeDashboardService().catch(
      (error: unknown) => {
        dashboardServicePromise = undefined;
        throw error;
      },
    );
  }
  return dashboardServicePromise;
}
