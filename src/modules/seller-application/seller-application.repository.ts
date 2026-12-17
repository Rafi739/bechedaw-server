import type {
  ClientSession,
  CreateIndexesOptions,
  Filter,
  FindOptions,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import type {
  SellerApplication,
  SellerApplicationRecord,
} from "./seller-application.model.js";
import type {
  SellerApplicationListInput,
  SellerApplicationRepositoryCreateInput,
} from "./seller-application.validation.js";

export type SellerApplicationReviewUpdate =
  | {
      status: "approved";
      reviewedBy: string;
      reviewedAt: Date;
    }
  | {
      status: "rejected";
      reviewedBy: string;
      reviewedAt: Date;
      rejectionReason: string;
    };

export interface SellerApplicationCursor {
  toArray(): Promise<SellerApplicationRecord[]>;
}

export interface SellerApplicationCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<SellerApplication>,
    options?: { session?: ClientSession },
  ): Promise<{ insertedId: ObjectId }>;
  findOne(
    filter: Filter<SellerApplication>,
    options?: { session?: ClientSession },
  ): Promise<SellerApplicationRecord | null>;
  find(
    filter: Filter<SellerApplication>,
    options?: FindOptions,
  ): SellerApplicationCursor;
  countDocuments(
    filter: Filter<SellerApplication>,
    options?: { session?: ClientSession },
  ): Promise<number>;
  updateOne(
    filter: Filter<SellerApplication>,
    update: UpdateFilter<SellerApplication>,
    options?: { session?: ClientSession },
  ): Promise<{ matchedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface SellerApplicationPage {
  items: SellerApplicationRecord[];
  page: number;
  pageSize: number;
  totalItems: number;
}

export interface SellerApplicationRepository {
  create(input: SellerApplicationRepositoryCreateInput): Promise<ObjectId>;
  findById(id: ObjectId): Promise<SellerApplicationRecord | null>;
  findByUserId(userId: string): Promise<SellerApplicationRecord[]>;
  list(input: SellerApplicationListInput): Promise<SellerApplicationPage>;
  updatePendingById(
    id: ObjectId,
    update: SellerApplicationReviewUpdate,
  ): Promise<boolean>;
  ensureIndexes(): Promise<void>;
}

const sellerApplicationIndexes = [
  {
    index: { userId: 1 },
    options: {
      unique: true,
      name: "seller_applications_one_pending_per_user",
      partialFilterExpression: { status: "pending" },
    },
  },
  {
    index: { userId: 1, createdAt: -1 },
    options: { name: "seller_applications_user_created" },
  },
  {
    index: { status: 1, createdAt: -1 },
    options: { name: "seller_applications_status_created" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

export function createSellerApplicationRepository(
  collection: SellerApplicationCollectionPort,
  session?: ClientSession,
): SellerApplicationRepository {
  const sessionOptions = session ? { session } : undefined;

  return {
    async create(input): Promise<ObjectId> {
      const now = new Date();
      const result = await collection.insertOne(
        {
          ...input,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
        sessionOptions,
      );

      return result.insertedId;
    },

    findById(id): Promise<SellerApplicationRecord | null> {
      return collection.findOne({ _id: id }, sessionOptions);
    },

    findByUserId(userId): Promise<SellerApplicationRecord[]> {
      return collection
        .find({ userId }, { sort: { createdAt: -1 }, ...sessionOptions })
        .toArray();
    },

    async list(input): Promise<SellerApplicationPage> {
      const filter: Filter<SellerApplication> = input.status
        ? { status: input.status }
        : {};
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
      };
    },

    async updatePendingById(id, update): Promise<boolean> {
      const changes: Partial<SellerApplication> = {
        status: update.status,
        reviewedBy: update.reviewedBy,
        reviewedAt: update.reviewedAt,
        updatedAt: update.reviewedAt,
      };

      if (update.status === "rejected") {
        changes.rejectionReason = update.rejectionReason;
      }

      const result = await collection.updateOne(
        { _id: id, status: "pending" },
        { $set: changes },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of sellerApplicationIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getSellerApplicationRepository() {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createSellerApplicationRepository(
    database.collection<SellerApplication>("sellerApplications"),
  );
}
