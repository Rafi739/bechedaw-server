import type {
  ClientSession,
  CreateIndexesOptions,
  Filter,
  FindOptions,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
} from "mongodb";
import type { Review, ReviewRecord } from "./review.model.js";
import type { ReviewListQueryInput } from "./review.validation.js";

export type ReviewCreateDocumentInput = Omit<
  Review,
  "createdAt" | "updatedAt"
>;

export interface ReviewCursor {
  toArray(): Promise<ReviewRecord[]>;
}

export interface ReviewCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<Review>,
    options?: { session?: ClientSession },
  ): Promise<{ insertedId: ObjectId }>;
  findOne(
    filter: Filter<Review>,
    options?: { session?: ClientSession },
  ): Promise<ReviewRecord | null>;
  find(
    filter: Filter<Review>,
    options?: FindOptions,
  ): ReviewCursor;
  countDocuments(
    filter: Filter<Review>,
    options?: { session?: ClientSession },
  ): Promise<number>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface ReviewPage {
  items: ReviewRecord[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface ReviewRepository {
  create(id: ObjectId, input: ReviewCreateDocumentInput): Promise<void>;
  findByOrder(orderId: ObjectId): Promise<ReviewRecord | null>;
  hasHistoryForListing(listingId: ObjectId): Promise<boolean>;
  listByListing(
    listingId: ObjectId,
    input: ReviewListQueryInput,
  ): Promise<ReviewPage>;
  ensureIndexes(): Promise<void>;
}

const reviewIndexes = [
  {
    index: { orderId: 1 },
    options: { unique: true, name: "reviews_order_unique" },
  },
  {
    index: { listingId: 1, createdAt: -1, _id: -1 },
    options: { name: "reviews_listing_created" },
  },
  {
    index: { buyerId: 1, createdAt: -1, _id: -1 },
    options: { name: "reviews_buyer_created" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

export function createReviewRepository(
  collection: ReviewCollectionPort,
  session?: ClientSession,
): ReviewRepository {
  const sessionOptions = session ? { session } : undefined;

  return {
    async create(id, input): Promise<void> {
      const now = new Date();
      await collection.insertOne(
        {
          _id: id,
          ...input,
          createdAt: now,
          updatedAt: now,
        },
        sessionOptions,
      );
    },

    findByOrder(orderId): Promise<ReviewRecord | null> {
      return collection.findOne({ orderId }, sessionOptions);
    },

    async hasHistoryForListing(listingId): Promise<boolean> {
      return (
        (await collection.findOne({ listingId }, sessionOptions)) !== null
      );
    },

    async listByListing(listingId, input): Promise<ReviewPage> {
      const filter: Filter<Review> = { listingId };
      const skip = (input.page - 1) * input.pageSize;
      const [items, totalItems] = await Promise.all([
        collection
          .find(filter, {
            sort: { createdAt: -1, _id: -1 },
            skip,
            limit: input.pageSize,
          })
          .toArray(),
        collection.countDocuments(filter),
      ]);

      return {
        items,
        page: input.page,
        pageSize: input.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / input.pageSize),
      };
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of reviewIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getReviewRepository(): Promise<ReviewRepository> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createReviewRepository(database.collection<Review>("reviews"));
}
