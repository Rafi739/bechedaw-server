import assert from "node:assert/strict";
import { MongoServerError, ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { CategoryRecord } from "./category.model.js";
import {
  createCategoryService,
  type CategoryService,
} from "./category.service.js";

const adminId = "admin-user";

function createSession(
  userId: string,
  role: AuthSession["user"]["role"],
): AuthSession {
  const now = new Date();
  return {
    session: {
      id: "verified-session",
      createdAt: now,
      updatedAt: now,
      userId,
      expiresAt: new Date(now.getTime() + 60_000),
      token: "verified-session-token",
    },
    user: {
      id: userId,
      createdAt: now,
      updatedAt: now,
      name: "Test User",
      email: "test@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeRecord(overrides: Partial<CategoryRecord> = {}): CategoryRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    name: "Cameras",
    slug: "cameras",
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(
  overrides: Partial<Parameters<typeof createCategoryService>[0]> = {},
): { service: CategoryService; state: { deleted: boolean; limit?: number } } {
  const record = makeRecord();
  const state: { deleted: boolean; limit?: number } = { deleted: false };
  const repository: Parameters<typeof createCategoryService>[0] = {
    async create() {
      return record._id;
    },
    async findById(id) {
      return id.equals(record._id) ? record : null;
    },
    async updateById(id) {
      return id.equals(record._id);
    },
    async deleteById(id) {
      state.deleted = id.equals(record._id);
      return state.deleted;
    },
    async listActive(limit) {
      state.limit = limit;
      return [record];
    },
    async hasListings() {
      return false;
    },
    async ensureIndexes() {},
    ...overrides,
  };

  return { service: createCategoryService(repository), state };
}

test("category service validates bounded public listing and requires admin writes", async () => {
  const { service, state } = makeService();
  const categories = await service.listActive({ limit: "25" });
  assert.equal(categories.length, 1);
  assert.equal(state.limit, 25);

  await assert.rejects(
    service.listActive({ limit: "101" }),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    service.create({ name: "Cameras", slug: "cameras" }, null),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 401,
  );
  await assert.rejects(
    service.create(
      { name: "Cameras", slug: "cameras" },
      createSession("buyer-user", "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );

  const created = await service.create(
    { name: "Cameras", slug: "cameras" },
    createSession(adminId, "admin"),
  );
  assert.equal(created.slug, "cameras");
});

test("category writes validate strictly, map duplicate slugs, and reject referenced deletion", async () => {
  const duplicateError = new MongoServerError({
    message: "duplicate slug",
    code: 11000,
    keyPattern: { slug: 1 },
  });
  const categoryId = new ObjectId();
  const { service, state } = makeService({
    async create() {
      throw duplicateError;
    },
    async hasListings() {
      return true;
    },
  });
  const admin = createSession(adminId, "admin");

  await assert.rejects(
    service.create(
      { name: "Cameras", slug: "cameras", isActive: true, extra: true },
      admin,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    service.create({ name: "Cameras", slug: "cameras" }, admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  await assert.rejects(
    service.update("bad-id", { name: "Cameras" }, admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    service.delete(categoryId.toHexString(), admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal(state.deleted, false);
});

test("unreferenced categories can be updated and deleted", async () => {
  const { service, state } = makeService();
  const admin = createSession(adminId, "admin");
  const category = await service.update(
    (await service.listActive({}))[0]?._id.toHexString(),
    { isActive: false },
    admin,
  );

  assert.equal(category.isActive, true);
  await service.delete(category._id.toHexString(), admin);
  assert.equal(state.deleted, true);
});
