import {
  MongoServerError,
  ObjectId,
  type Db,
  type MongoClient,
} from "mongodb";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import type { Listing } from "../listing/listing.model.js";
import {
  createListingRepository,
  type ListingRepository,
} from "../listing/listing.repository.js";
import type { Order } from "../order/order.model.js";
import {
  createOrderRepository,
  type OrderRepository,
} from "../order/order.repository.js";
import type {
  PublicReview,
  Review,
  ReviewRecord,
} from "./review.model.js";
import {
  createReviewRepository,
  type ReviewPage,
  type ReviewRepository,
} from "./review.repository.js";
import {
  reviewCreateSchema,
  reviewListQuerySchema,
  reviewListingIdSchema,
  reviewReviewerNameSchema,
} from "./review.validation.js";

type ReviewTransactionOrderRepository = Pick<OrderRepository, "findById">;
type ReviewTransactionListingRepository = Pick<
  ListingRepository,
  "findById" | "findPublicById" | "addReviewRating"
>;

export interface ReviewTransactionRepositories {
  orders: ReviewTransactionOrderRepository;
  listings: ReviewTransactionListingRepository;
  reviews: ReviewRepository;
}

export type ReviewTransactionRunner = <Result extends object>(
  operation: (transaction: ReviewTransactionRepositories) => Promise<Result>,
) => Promise<Result>;

export interface PublicReviewPage {
  items: PublicReview[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface ReviewService {
  create(
    input: unknown,
    buyer: AuthSession | null | undefined,
  ): Promise<PublicReview>;
  listByListing(
    listingId: unknown,
    input: unknown,
  ): Promise<PublicReviewPage>;
}

function assertBuyer(
  buyer: AuthSession | null | undefined,
): asserts buyer is AuthSession {
  if (!buyer || !buyer.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }
  if (!isUserRole(buyer.user.role) || buyer.user.role !== "buyer") {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function toPublicReview(review: ReviewRecord): PublicReview {
  return {
    _id: review._id,
    rating: review.rating,
    comment: review.comment,
    reviewerName: review.reviewerName,
    createdAt: review.createdAt,
  };
}

function toPublicPage(page: ReviewPage): PublicReviewPage {
  return {
    items: page.items.map(toPublicReview),
    page: page.page,
    pageSize: page.pageSize,
    totalItems: page.totalItems,
    totalPages: page.totalPages,
  };
}

function isDuplicateReview(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

function isTransactionConflict(error: unknown): boolean {
  return (
    error instanceof MongoServerError &&
    (error.code === 112 || error.hasErrorLabel("TransientTransactionError"))
  );
}

export function createReviewService(
  reviews: ReviewRepository,
  listings: ReviewTransactionListingRepository,
  runTransaction: ReviewTransactionRunner,
): ReviewService {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (!indexInitialization) {
      indexInitialization = reviews.ensureIndexes().catch((error: unknown) => {
        indexInitialization = undefined;
        throw error;
      });
    }
    return indexInitialization;
  }

  async function withTransaction<T extends object>(
    operation: (transaction: ReviewTransactionRepositories) => Promise<T>,
  ): Promise<T> {
    try {
      return await runTransaction(operation);
    } catch (error) {
      if (isDuplicateReview(error) || isTransactionConflict(error)) {
        throw new HttpError(409, "Review could not be created due to a conflict");
      }
      throw error;
    }
  }

  return {
    async create(input, buyer) {
      assertBuyer(buyer);
      const request = reviewCreateSchema.safeParse(input);
      if (!request.success) {
        throw new HttpError(400, "Invalid review input");
      }
      const reviewerName = reviewReviewerNameSchema.safeParse(
        buyer.user.name,
      );
      if (!reviewerName.success) {
        throw new HttpError(400, "Buyer profile is not ready to leave a review");
      }

      await ensureIndexesInitialized();

      return withTransaction(async (transaction) => {
        const order = await transaction.orders.findById(
          request.data.orderId,
        );
        if (!order || order.buyerId !== buyer.user.id) {
          throw new HttpError(404, "Order not found");
        }
        if (order.status !== "delivered") {
          throw new HttpError(409, "Only delivered orders can be reviewed");
        }

        const listing = await transaction.listings.findById(order.listingId);
        if (!listing) {
          throw new HttpError(404, "Listing not found");
        }
        if (listing.sellerId !== order.sellerId) {
          throw new HttpError(409, "Order listing ownership is inconsistent");
        }
        if (listing.sellerId === buyer.user.id) {
          throw new HttpError(403, "You cannot review your own listing");
        }
        if (await transaction.reviews.findByOrder(order._id)) {
          throw new HttpError(409, "This order has already been reviewed");
        }

        const reviewId = new ObjectId();
        await transaction.reviews.create(reviewId, {
          orderId: order._id,
          listingId: listing._id,
          buyerId: buyer.user.id,
          sellerId: listing.sellerId,
          reviewerName: reviewerName.data,
          rating: request.data.rating,
          comment: request.data.comment,
        });

        const listingUpdated = await transaction.listings.addReviewRating(
          listing._id,
          request.data.rating,
        );
        if (!listingUpdated) {
          throw new HttpError(404, "Listing not found");
        }

        const review = await transaction.reviews.findByOrder(order._id);
        if (!review) {
          throw new HttpError(500, "Review could not be created");
        }
        return toPublicReview(review);
      });
    },

    async listByListing(listingId, input) {
      const parsedListingId = reviewListingIdSchema.safeParse(listingId);
      if (!parsedListingId.success) {
        throw new HttpError(400, "Invalid listing ID");
      }
      const query = reviewListQuerySchema.safeParse(input);
      if (!query.success) {
        throw new HttpError(400, "Invalid review query");
      }

      await ensureIndexesInitialized();
      const listing = await listings.findById(parsedListingId.data);
      if (
        !listing ||
        listing.orderReservationId !== undefined ||
        (listing.status !== "active" && listing.status !== "sold")
      ) {
        throw new HttpError(404, "Listing not found");
      }

      return toPublicPage(
        await reviews.listByListing(listing._id, query.data),
      );
    },
  };
}

export function createMongoReviewTransactionRunner(
  client: MongoClient,
  database: Db,
): ReviewTransactionRunner {
  const orderCollection = database.collection<Order>("orders");
  const listingCollection = database.collection<Listing>("listings");
  const reviewCollection = database.collection<Review>("reviews");

  return async <Result extends object>(
    operation: (
      transaction: ReviewTransactionRepositories,
    ) => Promise<Result>,
  ): Promise<Result> => {
    const session = client.startSession();

    try {
      const result = await session.withTransaction(async () =>
        operation({
          orders: createOrderRepository(orderCollection, session),
          listings: createListingRepository(listingCollection, session),
          reviews: createReviewRepository(reviewCollection, session),
        }),
      );
      if (result === undefined) {
        throw new Error("MongoDB transaction completed without a result.");
      }
      return result;
    } finally {
      await session.endSession();
    }
  };
}

type ReviewServiceInstance = ReturnType<typeof createReviewService>;

let reviewServicePromise: Promise<ReviewServiceInstance> | undefined;

async function initializeReviewService(): Promise<ReviewServiceInstance> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();
  const reviews = createReviewRepository(database.collection<Review>("reviews"));
  const listings = createListingRepository(
    database.collection<Listing>("listings"),
  );

  return createReviewService(
    reviews,
    listings,
    createMongoReviewTransactionRunner(database.client, database),
  );
}

export function getReviewService(): Promise<ReviewServiceInstance> {
  if (!reviewServicePromise) {
    reviewServicePromise = initializeReviewService().catch(
      (error: unknown) => {
        reviewServicePromise = undefined;
        throw error;
      },
    );
  }
  return reviewServicePromise;
}
