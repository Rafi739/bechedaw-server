import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { CategoryRecord } from "./category.model.js";
import { createCategoryRouter } from "./category.routes.js";
import type { CategoryService } from "./category.service.js";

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

function makeCategory(): CategoryRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    name: "Cameras",
    slug: "cameras",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

function makeService(
  overrides: Partial<CategoryService> = {},
): CategoryService {
  const category = makeCategory();
  return {
    async listActive() {
      return [category];
    },
    async create() {
      return category;
    },
    async update() {
      return category;
    },
    async delete() {},
    ...overrides,
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function withCategoryServer(
  session: AuthSession | null,
  service: CategoryService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/categories",
    createCategoryRouter(
      async () => service,
      createRequireAuth(async () => session),
    ),
  );
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await closeServer(server);
  }
}

test("active categories are public and admin mutations require an admin session", async () => {
  const category = makeCategory();
  let receivedLimit: unknown;
  let writeCalls = 0;
  const service = makeService({
    async listActive(query) {
      receivedLimit = query;
      return [category];
    },
    async create() {
      writeCalls += 1;
      return category;
    },
    async update() {
      writeCalls += 1;
      return category;
    },
    async delete() {
      writeCalls += 1;
    },
  });

  await withCategoryServer(null, service, async (baseUrl) => {
    const publicResponse = await fetch(
      `${baseUrl}/api/categories?limit=30`,
    );
    assert.equal(publicResponse.status, 200);
    assert.equal(receivedLimit && JSON.stringify(receivedLimit), '{"limit":"30"}');
    const body = (await publicResponse.json()) as {
      items: Array<{ slug: string }>;
    };
    assert.equal(body.items[0]?.slug, "cameras");

    for (const [method, path, body] of [
      ["POST", "/api/categories", { name: "Cameras", slug: "cameras" }],
      ["PATCH", `/api/categories/${category._id.toHexString()}`, { name: "New name" }],
      ["DELETE", `/api/categories/${category._id.toHexString()}`, undefined],
    ] as const) {
      const options: RequestInit = { method };
      if (body !== undefined) {
        options.headers = { "content-type": "application/json" };
        options.body = JSON.stringify(body);
      }
      const response = await fetch(`${baseUrl}${path}`, options);
      assert.equal(response.status, 401);
    }
  });

  await withCategoryServer(
    createSession("buyer-user", "buyer"),
    service,
    async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/categories/${category._id.toHexString()}`,
        { method: "DELETE" },
      );
      assert.equal(response.status, 403);
    },
  );
  assert.equal(writeCalls, 0);
});

test("admins can create, update, and delete categories through the routes", async () => {
  const category = makeCategory();
  let updatedId: unknown;
  let receivedPatch: unknown;
  let deletedId: unknown;
  const service = makeService({
    async update(id, input) {
      updatedId = id;
      receivedPatch = input;
      return category;
    },
    async delete(id) {
      deletedId = id;
    },
  });

  await withCategoryServer(
    createSession("admin-user", "admin"),
    service,
    async (baseUrl) => {
      const createResponse = await fetch(`${baseUrl}/api/categories`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Cameras", slug: "cameras" }),
      });
      assert.equal(createResponse.status, 201);

      const updateResponse = await fetch(
        `${baseUrl}/api/categories/${category._id.toHexString()}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isActive: false }),
        },
      );
      assert.equal(updateResponse.status, 200);
      assert.equal(updatedId, category._id.toHexString());
      assert.deepEqual(receivedPatch, { isActive: false });

      const deleteResponse = await fetch(
        `${baseUrl}/api/categories/${category._id.toHexString()}`,
        { method: "DELETE" },
      );
      assert.equal(deleteResponse.status, 204);
      assert.equal(deletedId, category._id.toHexString());
    },
  );
});
