import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import type {
  CreateIndexesOptions,
  Filter,
  FindOptions,
  IndexSpecification,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import { test } from "node:test";
import type { Category } from "./category.model.js";
import {
  createCategoryRepository,
  type CategoryCollectionPort,
} from "./category.repository.js";
import {
  categoryCreateSchema,
  categoryUpdateSchema,
} from "./category.validation.js";

test("category create validation trims required values and defaults active status", () => {
  const category = categoryCreateSchema.parse({
    name: "  Cameras ",
    slug: "  CAMERAS ",
    imageUrl: "https://images.example.test/cameras.jpg",
  });

  assert.equal(category.name, "Cameras");
  assert.equal(category.slug, "cameras");
  assert.equal(category.isActive, true);
});

test("category validation rejects empty required values and invalid URLs", () => {
  assert.equal(
    categoryCreateSchema.safeParse({ name: " ", slug: "cameras" }).success,
    false,
  );
  assert.equal(
    categoryCreateSchema.safeParse({ name: "Cameras", slug: "bad slug" })
      .success,
    false,
  );
  assert.equal(
    categoryCreateSchema.safeParse({
      name: "Cameras",
      slug: "cameras",
      imageUrl: "javascript:alert(1)",
    }).success,
    false,
  );
  assert.equal(categoryUpdateSchema.safeParse({}).success, false);
});

test("category repository stores timestamps, queries by slug, and creates indexes", async () => {
  const insertedId = new ObjectId();
  let insertedDocument: OptionalUnlessRequiredId<Category> | undefined;
  let lastFilter: Filter<Category> | undefined;
  let lastListFilter: Filter<Category> | undefined;
  let lastListOptions: FindOptions | undefined;
  let lastUpdateFilter: Filter<Category> | undefined;
  let lastUpdate: UpdateFilter<Category> | undefined;
  let matchedCount = 1;
  const indexes: Array<{
    index: IndexSpecification;
    options: CreateIndexesOptions | undefined;
  }> = [];

  const collection: CategoryCollectionPort = {
    async insertOne(document) {
      insertedDocument = document;
      return { insertedId };
    },
    async findOne(filter) {
      lastFilter = filter;
      return null;
    },
    find(filter, options) {
      lastListFilter = filter;
      lastListOptions = options;
      return { async toArray() { return []; } };
    },
    async deleteOne() {
      return { deletedCount: 1 };
    },
    async updateOne(filter, update) {
      lastUpdateFilter = filter;
      lastUpdate = update;
      return { matchedCount };
    },
    async createIndex(index, options) {
      indexes.push({ index, options });
      return options?.name ?? "unnamed-index";
    },
  };
  let referenceFilter: { categoryId: ObjectId } | undefined;
  const repository = createCategoryRepository(collection, {
    async countDocuments(filter) {
      referenceFilter = filter;
      return 0;
    },
  });

  const createdId = await repository.create(
    categoryCreateSchema.parse({ name: "Cameras", slug: "cameras" }),
  );

  assert.equal(createdId, insertedId);
  assert.ok(insertedDocument);
  assert.ok(insertedDocument.createdAt instanceof Date);
  assert.equal(insertedDocument.createdAt, insertedDocument.updatedAt);

  await repository.findBySlug("cameras");
  assert.deepEqual(lastFilter, { slug: "cameras" });
  assert.deepEqual(await repository.listActive(25), []);
  assert.deepEqual(lastListFilter, { isActive: true });
  assert.deepEqual(lastListOptions, { sort: { name: 1, _id: 1 }, limit: 25 });
  assert.equal(await repository.hasListings(insertedId), false);
  assert.deepEqual(referenceFilter, { categoryId: insertedId });
  assert.equal(await repository.deleteById(insertedId), true);

  const wasUpdated = await repository.updateById(
    insertedId,
    categoryUpdateSchema.parse({ name: "Cameras & Lenses", isActive: false }),
  );
  assert.equal(wasUpdated, true);
  assert.deepEqual(lastUpdateFilter, { _id: insertedId });
  assert.ok(lastUpdate?.$set?.updatedAt instanceof Date);
  assert.equal(lastUpdate?.$set?.name, "Cameras & Lenses");
  assert.equal(lastUpdate?.$set?.isActive, false);
  assert.equal("createdAt" in (lastUpdate?.$set ?? {}), false);
  assert.equal("sellerId" in (lastUpdate?.$set ?? {}), false);

  matchedCount = 0;
  assert.equal(
    await repository.updateById(
      insertedId,
      categoryUpdateSchema.parse({ isActive: true }),
    ),
    false,
  );

  await repository.ensureIndexes();
  assert.deepEqual(indexes, [
    {
      index: { slug: 1 },
      options: { unique: true, name: "categories_slug_unique" },
    },
    {
      index: { isActive: 1, name: 1 },
      options: { name: "categories_active_name" },
    },
  ]);
});
