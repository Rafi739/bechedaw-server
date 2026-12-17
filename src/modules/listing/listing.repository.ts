import type {
  CreateIndexesOptions,
  Filter,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import type { Listing, ListingRecord } from "./listing.model.js";
import type {
  ListingRepositoryCreateInput,
  ListingUpdateInput,
} from "./listing.validation.js";

export interface ListingCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<Listing>,
  ): Promise<{ insertedId: ObjectId }>;
  findOne(filter: Filter<Listing>): Promise<ListingRecord | null>;
  updateOne(
    filter: Filter<Listing>,
    update: UpdateFilter<Listing>,
  ): Promise<{ matchedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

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
    index: { title: "text", description: "text" },
    options: { name: "listings_text_search" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

export function createListingRepository(collection: ListingCollectionPort) {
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
      return collection.findOne({ _id: id });
    },

    findBySlug(slug: string): Promise<ListingRecord | null> {
      return collection.findOne({ slug });
    },

    async updateById(
      id: ObjectId,
      patch: ListingUpdateInput,
    ): Promise<boolean> {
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

      const result = await collection.updateOne(
        { _id: id },
        { $set: updates },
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
