import type {
  ClientSession,
  CreateIndexesOptions,
  Document,
  Filter,
  FindOptions,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
  Sort,
  UpdateFilter,
} from "mongodb";
import type { Listing, ListingRecord } from "./listing.model.js";
import type {
  ListingListQueryInput,
  ListingModerationQueueQueryInput,
  ListingRepositoryCreateInput,
  ListingSellerUpdateInput,
  ListingSortOrder,
  ListingSellerListQueryInput,
  ListingUpdateInput,
} from "./listing.validation.js";

export interface ListingCursor {
  toArray(): Promise<ListingRecord[]>;
}

export interface ListingCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<Listing>,
  ): Promise<{ insertedId: ObjectId }>;
  findOne(
    filter: Filter<Listing>,
    options?: { session?: ClientSession },
  ): Promise<ListingRecord | null>;
  find(
    filter: Filter<Listing>,
    options?: FindOptions,
  ): ListingCursor;
  countDocuments(filter: Filter<Listing>): Promise<number>;
  updateOne(
    filter: Filter<Listing>,
    update: UpdateFilter<Listing> | Document[],
    options?: { session?: ClientSession },
  ): Promise<{ matchedCount: number }>;
  deleteOne(
    filter: Filter<Listing>,
    options?: { session?: ClientSession },
  ): Promise<{ deletedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface ListingPage {
  items: ListingRecord[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface ListingRepository {
  create(input: ListingRepositoryCreateInput): Promise<ObjectId>;
  findById(id: ObjectId): Promise<ListingRecord | null>;
  findBySlug(slug: string): Promise<ListingRecord | null>;
  findPublicById(id: ObjectId): Promise<ListingRecord | null>;
  findOwnedById(
    id: ObjectId,
    sellerId: string,
  ): Promise<ListingRecord | null>;
  listPublic(input: ListingListQueryInput): Promise<ListingPage>;
  listBySeller(
    sellerId: string,
    input: ListingSellerListQueryInput,
  ): Promise<ListingPage>;
  findModerationById(id: ObjectId): Promise<ListingRecord | null>;
  listModerationQueue(
    input: ListingModerationQueueQueryInput,
  ): Promise<ListingPage>;
  updateById(id: ObjectId, patch: ListingUpdateInput): Promise<boolean>;
  updateOwnedById(
    id: ObjectId,
    sellerId: string,
    patch: ListingSellerUpdateInput,
  ): Promise<boolean>;
  deleteOwnedById(id: ObjectId, sellerId: string): Promise<boolean>;
  reserveForOrder(id: ObjectId, orderId: ObjectId): Promise<boolean>;
  releaseOrderReservation(id: ObjectId, orderId: ObjectId): Promise<boolean>;
  sellReservedListing(id: ObjectId, orderId: ObjectId): Promise<boolean>;
  addReviewRating(id: ObjectId, rating: number): Promise<boolean>;
  reviewDraftById(
    id: ObjectId,
    update: ListingModerationUpdate,
  ): Promise<boolean>;
  ensureIndexes(): Promise<void>;
}

export type ListingModerationUpdate =
  | {
      status: "active";
      reviewedBy: string;
      reviewedAt: Date;
    }
  | {
      status: "rejected";
      reviewedBy: string;
      reviewedAt: Date;
      rejectionReason: string;
    };

const listingIndexes = [
  {
    index: { slug: 1 },
    options: { unique: true, name: "listings_slug_unique" },
  },
  {
    index: { sellerId: 1, status: 1, createdAt: -1 },
    options: { name: "listings_seller_status_created" },
  },
  {
    index: { categoryId: 1, status: 1, createdAt: -1 },
    options: { name: "listings_category_status_created" },
  },
  {
    index: { status: 1, price: 1, createdAt: -1 },
    options: { name: "listings_status_price_created" },
  },
  {
    index: { status: 1, createdAt: -1 },
    options: { name: "listings_status_created" },
  },
  {
    index: { title: "text", description: "text" },
    options: { name: "listings_text_search" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

const listingSorts = {
  newest: { createdAt: -1, _id: -1 },
  "price-asc": { price: 1, _id: 1 },
  "price-desc": { price: -1, _id: -1 },
} satisfies Record<ListingSortOrder, Sort>;

function listingUpdates(patch: ListingUpdateInput): Partial<Listing> {
  const updates: Partial<Listing> = { updatedAt: new Date() };
  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.slug !== undefined) updates.slug = patch.slug;
  if (patch.description !== undefined) {
    updates.description = patch.description;
  }
  if (patch.categoryId !== undefined) {
    updates.categoryId = patch.categoryId;
  }
  if (patch.price !== undefined) updates.price = patch.price;
  if (patch.condition !== undefined) updates.condition = patch.condition;
  if (patch.images !== undefined) updates.images = patch.images;
  if (patch.location !== undefined) updates.location = patch.location;
  if (patch.status !== undefined) updates.status = patch.status;

  return updates;
}

export function createListingRepository(
  collection: ListingCollectionPort,
  session?: ClientSession,
): ListingRepository {
  const sessionOptions = session ? { session } : undefined;

  return {
    async create(input: ListingRepositoryCreateInput): Promise<ObjectId> {
      const now = new Date();
      const result = await collection.insertOne({
        ...input,
        createdAt: now,
        updatedAt: now,
      });

      return result.insertedId;
    },

    findById(id: ObjectId): Promise<ListingRecord | null> {
      return collection.findOne({ _id: id }, sessionOptions);
    },

    findBySlug(slug: string): Promise<ListingRecord | null> {
      return collection.findOne({ slug }, sessionOptions);
    },

    findPublicById(id: ObjectId): Promise<ListingRecord | null> {
      return collection.findOne(
        {
          _id: id,
          status: "active",
          orderReservationId: { $exists: false },
        },
        sessionOptions,
      );
    },

    findOwnedById(
      id: ObjectId,
      sellerId: string,
    ): Promise<ListingRecord | null> {
      return collection.findOne(
        {
          _id: id,
          sellerId,
          status: { $in: ["draft", "active"] },
          orderReservationId: { $exists: false },
        },
        sessionOptions,
      );
    },

    findModerationById(id: ObjectId): Promise<ListingRecord | null> {
      return collection.findOne({ _id: id, status: "draft" });
    },

    async listPublic(input: ListingListQueryInput): Promise<ListingPage> {
      const filter: Filter<Listing> = {
        status: "active",
        orderReservationId: { $exists: false },
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
        ...(input.condition ? { condition: input.condition } : {}),
        ...(input.search ? { $text: { $search: input.search } } : {}),
      };
      const skip = (input.page - 1) * input.pageSize;
      const [items, totalItems] = await Promise.all([
        collection
          .find(filter, {
            sort: listingSorts[input.sort],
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

    async listBySeller(
      sellerId: string,
      input: ListingSellerListQueryInput,
    ): Promise<ListingPage> {
      const filter: Filter<Listing> = {
        sellerId,
        ...(input.status ? { status: input.status } : {}),
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
        ...(input.condition ? { condition: input.condition } : {}),
        ...(input.search ? { $text: { $search: input.search } } : {}),
      };
      const skip = (input.page - 1) * input.pageSize;
      const [items, totalItems] = await Promise.all([
        collection.find(filter, {
          sort: listingSorts[input.sort],
          skip,
          limit: input.pageSize,
        }).toArray(),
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

    async listModerationQueue(
      input: ListingModerationQueueQueryInput,
    ): Promise<ListingPage> {
      const filter: Filter<Listing> = { status: "draft" };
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

    async updateById(
      id: ObjectId,
      patch: ListingUpdateInput,
    ): Promise<boolean> {
      const result = await collection.updateOne(
        { _id: id },
        { $set: listingUpdates(patch) },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async updateOwnedById(
      id: ObjectId,
      sellerId: string,
      patch: ListingSellerUpdateInput,
    ): Promise<boolean> {
      const updates = listingUpdates(patch);
      updates.status = "draft";
      const result = await collection.updateOne(
        {
          _id: id,
          sellerId,
          status: { $in: ["draft", "active"] },
          orderReservationId: { $exists: false },
        },
        {
          $set: updates,
          $unset: {
            reviewedBy: "",
            reviewedAt: "",
            rejectionReason: "",
          },
        },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async deleteOwnedById(id: ObjectId, sellerId: string): Promise<boolean> {
      const result = await collection.deleteOne(
        {
          _id: id,
          sellerId,
          status: { $ne: "sold" },
          orderReservationId: { $exists: false },
        },
        sessionOptions,
      );
      return result.deletedCount > 0;
    },

    async reserveForOrder(id, orderId): Promise<boolean> {
      const result = await collection.updateOne(
        {
          _id: id,
          status: "active",
          orderReservationId: { $exists: false },
        },
        {
          $set: {
            orderReservationId: orderId,
            updatedAt: new Date(),
          },
        },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async releaseOrderReservation(id, orderId): Promise<boolean> {
      const result = await collection.updateOne(
        { _id: id, status: "active", orderReservationId: orderId },
        {
          $set: { updatedAt: new Date() },
          $unset: { orderReservationId: "" },
        },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async sellReservedListing(id, orderId): Promise<boolean> {
      const result = await collection.updateOne(
        { _id: id, status: "active", orderReservationId: orderId },
        {
          $set: { status: "sold", updatedAt: new Date() },
          $unset: { orderReservationId: "" },
        },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async addReviewRating(id, rating): Promise<boolean> {
      const currentCount = { $ifNull: ["$reviewCount", 0] };
      const nextCount = { $add: [currentCount, 1] };
      const currentTotal = {
        $multiply: [
          { $ifNull: ["$averageRating", 0] },
          currentCount,
        ],
      };
      const result = await collection.updateOne(
        { _id: id },
        [
          {
            $set: {
              reviewCount: nextCount,
              averageRating: {
                $divide: [
                  { $add: [currentTotal, rating] },
                  nextCount,
                ],
              },
              updatedAt: new Date(),
            },
          },
        ],
        sessionOptions,
      );
      return result.matchedCount > 0;
    },

    async reviewDraftById(
      id: ObjectId,
      update: ListingModerationUpdate,
    ): Promise<boolean> {
      const changes: Partial<Listing> = {
        status: update.status,
        reviewedBy: update.reviewedBy,
        reviewedAt: update.reviewedAt,
        updatedAt: update.reviewedAt,
      };

      if (update.status === "rejected") {
        changes.rejectionReason = update.rejectionReason;
      }

      const result = await collection.updateOne(
        { _id: id, status: "draft" },
        { $set: changes },
        sessionOptions,
      );

      return result.matchedCount > 0;
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of listingIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getListingRepository() {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createListingRepository(database.collection<Listing>("listings"));
}
