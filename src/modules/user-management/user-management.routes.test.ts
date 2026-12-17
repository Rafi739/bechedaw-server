import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import { createRequireAuth } from "../auth/auth.middleware.js";
import type { AuthSession } from "../auth/auth.types.js";
import { createUserManagementRouter } from "./user-management.routes.js";
import type {
  AdminUserProfile,
  UserManagementService,
} from "./user-management.service.js";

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
      email: "private@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeUser(): AdminUserProfile {
  return {
    id: new ObjectId().toHexString(),
    name: "Ayesha Rahman",
    email: "ayesha@example.test",
    role: "buyer",
    createdAt: new Date("2026-01-02T03:04:05.000Z"),
    emailVerified: true,
  };
}

function createService(
  overrides: Partial<UserManagementService> = {},
): UserManagementService {
  const user = makeUser();
  return {
    async list() {
      return {
        items: [user],
        pagination: {
          page: 1,
          limit: 20,
          totalItems: 1,
          totalPages: 1,
        },
      };
    },
    async getById() {
      return user;
    },
    async updateRole() {
      return { ...user, role: "admin" };
    },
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

async function withUserManagementServer(
  session: AuthSession | null,
  service: UserManagementService,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/users",
    createUserManagementRouter(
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

test("user management routes reject guests, buyers, and sellers", async () => {
  const id = new ObjectId().toHexString();
  let serviceCalls = 0;
  const service = createService({
    async list() {
      serviceCalls += 1;
      return {
        items: [],
        pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
      };
    },
    async getById() {
      serviceCalls += 1;
      return makeUser();
    },
    async updateRole() {
      serviceCalls += 1;
      return makeUser();
    },
  });
  const requests: Array<{
    method: string;
    path: string;
    body?: unknown;
  }> = [
    { method: "GET", path: "/api/admin/users" },
    { method: "GET", path: `/api/admin/users/${id}` },
    {
      method: "PATCH",
      path: `/api/admin/users/${id}/role`,
      body: { role: "admin" },
    },
  ];

  await withUserManagementServer(null, service, async (baseUrl) => {
    for (const request of requests) {
      const response = await fetch(`${baseUrl}${request.path}`, {
        method: request.method,
        ...(request.body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(request.body),
            }),
      });
      assert.equal(response.status, 401);
    }
  });

  for (const role of ["buyer", "seller"] as const) {
    await withUserManagementServer(
      createSession(`${role}-id`, role),
      service,
      async (baseUrl) => {
        for (const request of requests) {
          const response = await fetch(`${baseUrl}${request.path}`, {
            method: request.method,
            ...(request.body === undefined
              ? {}
              : {
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(request.body),
                }),
          });
          assert.equal(response.status, 403);
        }
      },
    );
  }
  assert.equal(serviceCalls, 0);
});

test("admin can list, inspect, and change roles through safe response shapes", async () => {
  const user = makeUser();
  const admin = createSession(new ObjectId().toHexString(), "admin");
  let receivedQuery: unknown;
  let receivedId: unknown;
  let receivedRoleInput: unknown;
  let receivedAdmin: AuthSession | null | undefined;
  const service = createService({
    async list(query, session) {
      receivedQuery = query;
      receivedAdmin = session;
      return {
        items: [user],
        pagination: {
          page: 2,
          limit: 5,
          totalItems: 6,
          totalPages: 2,
        },
      };
    },
    async getById(id, session) {
      receivedId = id;
      receivedAdmin = session;
      return user;
    },
    async updateRole(id, input, session) {
      receivedId = id;
      receivedRoleInput = input;
      receivedAdmin = session;
      return { ...user, role: "admin" };
    },
  });

  await withUserManagementServer(admin, service, async (baseUrl) => {
    const listResponse = await fetch(
      `${baseUrl}/api/admin/users?page=2&limit=5&search=ayesha&role=buyer`,
    );
    assert.equal(listResponse.status, 200);
    assert.equal(
      JSON.stringify(receivedQuery),
      JSON.stringify({ page: "2", limit: "5", search: "ayesha", role: "buyer" }),
    );
    assert.equal(receivedAdmin, admin);
    const listBody = await listResponse.text();
    assert.equal(
      listBody,
      JSON.stringify({
        items: [user],
        pagination: {
          page: 2,
          limit: 5,
          totalItems: 6,
          totalPages: 2,
        },
      }),
    );
    assert.equal(listBody.includes("password"), false);
    assert.equal(listBody.includes("token"), false);

    const detailResponse = await fetch(
      `${baseUrl}/api/admin/users/${user.id}`,
    );
    assert.equal(detailResponse.status, 200);
    assert.equal(receivedId, user.id);
    assert.equal(receivedAdmin, admin);
    assert.equal(
      await detailResponse.text(),
      JSON.stringify({ user }),
    );

    const roleResponse = await fetch(
      `${baseUrl}/api/admin/users/${user.id}/role`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "admin" }),
      },
    );
    assert.equal(roleResponse.status, 200);
    assert.equal(receivedId, user.id);
    assert.deepEqual(receivedRoleInput, { role: "admin" });
    assert.equal(receivedAdmin, admin);
    assert.equal(
      await roleResponse.text(),
      JSON.stringify({ user: { ...user, role: "admin" } }),
    );
  });
});

test("user database errors are returned as safe generic responses", async () => {
  const service = createService({
    async list() {
      throw new Error("private MongoDB collection details");
    },
  });

  await withUserManagementServer(
    createSession(new ObjectId().toHexString(), "admin"),
    service,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/admin/users`);
      const body = await response.text();
      assert.equal(response.status, 500);
      assert.equal(body.includes("private MongoDB collection details"), false);
      assert.equal(body.includes("Internal server error"), true);
    },
  );
});
