import type {
  CreateIndexesOptions,
  Filter,
  FindOptions,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import type { Category, CategoryRecord } from "./category.model.js";
import type {
  CategoryCreateInput,
  CategoryUpdateInput,
} from "./category.validation.js";

export interface CategoryCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<Category>,
  ): Promise<{ insertedId: ObjectId }>;
  findOne(filter: Filter<Category>): Promise<CategoryRecord | null>;
  find(
    filter: Filter<Category>,
    options?: FindOptions,
  ): { toArray(): Promise<CategoryRecord[]> };
  deleteOne(filter: Filter<Category>): Promise<{ deletedCount: number }>;
  updateOne(
    filter: Filter<Category>,
    update: UpdateFilter<Category>,
  ): Promise<{ matchedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface ListingCategoryReferenceCollectionPort {
  countDocuments(filter: { categoryId: ObjectId }): Promise<number>;
}

const categoryIndexes = [
  {
    index: { slug: 1 },
    options: { unique: true, name: "categories_slug_unique" },
  },
  {
    index: { isActive: 1, name: 1 },
    options: { name: "categories_active_name" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

export function createCategoryRepository(
  collection: CategoryCollectionPort,
  listings: ListingCategoryReferenceCollectionPort,
) {
  return {
    async create(input: CategoryCreateInput): Promise<ObjectId> {
      const now = new Date();
      const result = await collection.insertOne({
        ...input,
        createdAt: now,
        updatedAt: now,
      });

      return result.insertedId;
    },

    findById(id: ObjectId): Promise<CategoryRecord | null> {
      return collection.findOne({ _id: id });
    },

    findBySlug(slug: string): Promise<CategoryRecord | null> {
      return collection.findOne({ slug });
    },

    listActive(limit: number): Promise<CategoryRecord[]> {
      return collection
        .find({ isActive: true }, { sort: { name: 1, _id: 1 }, limit })
        .toArray();
    },

    async hasListings(id: ObjectId): Promise<boolean> {
      return (await listings.countDocuments({ categoryId: id })) > 0;
    },

    async updateById(
      id: ObjectId,
      patch: CategoryUpdateInput,
    ): Promise<boolean> {
      const updates: Partial<Category> = { updatedAt: new Date() };
      if (patch.name !== undefined) updates.name = patch.name;
      if (patch.slug !== undefined) updates.slug = patch.slug;
      if (patch.description !== undefined) {
        updates.description = patch.description;
      }
      if (patch.imageUrl !== undefined) updates.imageUrl = patch.imageUrl;
      if (patch.isActive !== undefined) updates.isActive = patch.isActive;

      const result = await collection.updateOne(
        { _id: id },
        { $set: updates },
      );

      return result.matchedCount > 0;
    },

    async deleteById(id: ObjectId): Promise<boolean> {
      const result = await collection.deleteOne({ _id: id });
      return result.deletedCount > 0;
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of categoryIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getCategoryRepository() {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createCategoryRepository(
    database.collection<Category>("categories"),
    database.collection<{ categoryId: ObjectId }>("listings"),
  );
}
