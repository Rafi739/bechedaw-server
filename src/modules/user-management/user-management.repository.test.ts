import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import type { BetterAuthUserRecord } from "./user-management.repository.js";
import {
  createUserManagementRepository,
  type UserManagementCollectionPort,
} from "./user-management.repository.js";

function makeUser(
  overrides: Partial<BetterAuthUserRecord> = {},
): BetterAuthUserRecord {
  return {
    _id: new ObjectId("64b64c2f0f7a4f2c8a9b1234"),
    name: "Ayesha Rahman",
    email: "ayesha@example.test",
    emailVerified: true,
    role: "buyer",
    createdAt: new Date("2026-01-02T03:04:05.000Z"),
    ...overrides,
  };
}

test("user repository searches name/email, filters role, and uses stable bounded pagination", async () => {
  const record = makeUser();
  let actualFilter:
    | Parameters<UserManagementCollectionPort["find"]>[0]
    | undefined;
  let countFilter: Parameters<
    UserManagementCollectionPort["countDocuments"]
  >[0] | undefined;
  let actualOptions:
    | Parameters<UserManagementCollectionPort["find"]>[1]
    | undefined;
  const collection: UserManagementCollectionPort = {
    async findOne() {
      return record;
    },
    find(filter, options) {
      actualFilter = filter;
      actualOptions = options;
      return { async toArray() { return [record]; } };
    },
    async countDocuments(filter) {
      countFilter = filter;
      return 21;
    },
    async updateOne() {
      return { matchedCount: 1 };
    },
    async createIndex() {
      return "index";
    },
  };
  const repository = createUserManagementRepository(collection);

  const page = await repository.list({
    page: 2,
    limit: 10,
    search: "Ayesha.*",
    role: "buyer",
  });

  assert.ok(actualFilter);
  assert.equal(actualFilter.role, "buyer");
  assert.ok(Array.isArray(actualFilter.$or));
  assert.equal(actualFilter.$or.length, 2);
  const searchClauses = actualFilter.$or;
  assert.ok(searchClauses[0]);
  assert.ok(searchClauses[1]);
  assert.equal(
    searchClauses[0].name instanceof RegExp
      ? searchClauses[0].name.source
      : "",
    "Ayesha\\.\\*",
  );
  assert.equal(
    searchClauses[1].email instanceof RegExp
      ? searchClauses[1].email.source
      : "",
    "Ayesha\\.\\*",
  );
  assert.deepEqual(countFilter, actualFilter);
  assert.ok(actualOptions);
  assert.deepEqual(actualOptions?.sort, { createdAt: -1, _id: -1 });
  assert.equal(actualOptions?.skip, 10);
  assert.equal(actualOptions?.limit, 10);
  assert.deepEqual(actualOptions?.projection, {
    _id: 1,
    name: 1,
    email: 1,
    emailVerified: 1,
    createdAt: 1,
    role: 1,
  });
  assert.deepEqual(page, {
    items: [record],
    page: 2,
    limit: 10,
    totalItems: 21,
    totalPages: 3,
  });
});

test("user detail projection and role updates touch only safe fields", async () => {
  const record = makeUser();
  let findOptions:
    | Parameters<UserManagementCollectionPort["findOne"]>[1]
    | undefined;
  let updateFilter: Parameters<
    UserManagementCollectionPort["updateOne"]
  >[0] | undefined;
  let updateDocument: Parameters<
    UserManagementCollectionPort["updateOne"]
  >[1] | undefined;
  const collection: UserManagementCollectionPort = {
    async findOne(_filter, options) {
      findOptions = options;
      return record;
    },
    find() {
      return { async toArray() { return []; } };
    },
    async countDocuments() {
      return 0;
    },
    async updateOne(filter, update) {
      updateFilter = filter;
      updateDocument = update;
      return { matchedCount: 1 };
    },
    async createIndex() {
      return "index";
    },
  };
  const repository = createUserManagementRepository(collection);

  assert.equal(await repository.findById(record._id), record);
  assert.deepEqual(findOptions?.projection, {
    _id: 1,
    name: 1,
    email: 1,
    emailVerified: 1,
    createdAt: 1,
    role: 1,
  });
  assert.equal(
    await repository.updateRoleIfCurrent(record._id, "buyer", "admin"),
    true,
  );
  assert.ok(updateFilter);
  assert.ok(updateDocument);
  assert.deepEqual(updateFilter, { _id: record._id, role: "buyer" });
  assert.deepEqual(updateDocument, { $set: { role: "admin" } });

  assert.equal(
    await repository.updateRoleIfCurrent(record._id, undefined, "buyer"),
    true,
  );
  assert.deepEqual(updateFilter, {
    _id: record._id,
    role: { $exists: false },
  });
});

test("user repository ensures role and newest-first indexes", async () => {
  const indexes: Array<{
    index: Parameters<UserManagementCollectionPort["createIndex"]>[0];
    options: Parameters<UserManagementCollectionPort["createIndex"]>[1];
  }> = [];
  const collection: UserManagementCollectionPort = {
    async findOne() {
      return null;
    },
    find() {
      return { async toArray() { return []; } };
    },
    async countDocuments() {
      return 0;
    },
    async updateOne() {
      return { matchedCount: 0 };
    },
    async createIndex(index, options) {
      indexes.push({ index, options });
      return options?.name ?? "index";
    },
  };

  await createUserManagementRepository(collection).ensureIndexes();

  assert.deepEqual(
    indexes.map(({ index, options }) => ({
      index,
      name: options?.name,
    })),
    [
      {
        index: { createdAt: -1, _id: -1 },
        name: "admin_users_created_id",
      },
      {
        index: { role: 1, createdAt: -1, _id: -1 },
        name: "admin_users_role_created_id",
      },
    ],
  );
});
