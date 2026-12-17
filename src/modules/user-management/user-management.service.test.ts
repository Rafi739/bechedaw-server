import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type {
  BetterAuthUserRecord,
  UserManagementRepository,
} from "./user-management.repository.js";
import { createUserManagementService } from "./user-management.service.js";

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
      name: "Verified Admin",
      email: "private@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeUser(
  id = new ObjectId(),
  overrides: Partial<BetterAuthUserRecord> = {},
): BetterAuthUserRecord {
  return {
    _id: id,
    name: "Ayesha Rahman",
    email: "ayesha@example.test",
    emailVerified: true,
    role: "buyer",
    createdAt: new Date("2026-01-02T03:04:05.000Z"),
    ...overrides,
  };
}

function createHarness(
  initialUsers: BetterAuthUserRecord[],
  options: {
    updateSucceeds?: boolean;
    listError?: Error;
  } = {},
) {
  const users = [...initialUsers];
  let listInput: Parameters<UserManagementRepository["list"]>[0] | undefined;
  let updateCalls = 0;
  let indexCalls = 0;
  const repository: UserManagementRepository = {
    async findById(id) {
      return users.find((user) => user._id.equals(id)) ?? null;
    },
    async list(input) {
      listInput = input;
      if (options.listError) {
        throw options.listError;
      }
      return {
        items: users,
        page: input.page,
        limit: input.limit,
        totalItems: users.length,
        totalPages: Math.ceil(users.length / input.limit),
      };
    },
    async updateRoleIfCurrent(id, expectedRole, role) {
      updateCalls += 1;
      if (options.updateSucceeds === false) {
        return false;
      }
      const user = users.find((item) => item._id.equals(id));
      if (!user || user.role !== expectedRole) {
        return false;
      }
      user.role = role;
      return true;
    },
    async ensureIndexes() {
      indexCalls += 1;
    },
  };

  return {
    service: createUserManagementService(repository),
    get listInput() {
      return listInput;
    },
    get updateCalls() {
      return updateCalls;
    },
    get indexCalls() {
      return indexCalls;
    },
  };
}

test("admin list validates pagination, search, and existing role filter", async () => {
  const user = makeUser();
  const harness = createHarness([user]);
  const admin = createSession(new ObjectId().toHexString(), "admin");
  const page = await harness.service.list(
    { page: "2", limit: "10", search: "  ayesha ", role: "buyer" },
    admin,
  );

  assert.deepEqual(harness.listInput, {
    page: 2,
    limit: 10,
    search: "ayesha",
    role: "buyer",
  });
  assert.equal(page.items[0]?.id, user._id.toHexString());
  assert.deepEqual(page.pagination, {
    page: 2,
    limit: 10,
    totalItems: 1,
    totalPages: 1,
  });

  for (const invalid of [
    { page: "0" },
    { page: "1000001" },
    { limit: "0" },
    { limit: "101" },
    { role: "superadmin" },
    { status: "suspended" },
    { email: "attacker@example.test" },
  ]) {
    await assert.rejects(
      harness.service.list(invalid, admin),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
});

test("user details expose only the safe Better Auth profile projection", async () => {
  const user = makeUser();
  const harness = createHarness([user]);
  const detail = await harness.service.getById(
    user._id.toHexString(),
    createSession(new ObjectId().toHexString(), "admin"),
  );

  assert.deepEqual(detail, {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
    role: "buyer",
    createdAt: user.createdAt,
    emailVerified: true,
  });
  assert.deepEqual(Object.keys(detail).sort(), [
    "createdAt",
    "email",
    "emailVerified",
    "id",
    "name",
    "role",
  ]);
  assert.equal("password" in detail, false);
  assert.equal("sessions" in detail, false);
  assert.equal("token" in detail, false);
});

test("invalid user IDs and missing users return safe errors", async () => {
  const harness = createHarness([]);
  const admin = createSession(new ObjectId().toHexString(), "admin");

  await assert.rejects(
    harness.service.getById("not-an-object-id", admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.getById(new ObjectId().toHexString(), admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 404,
  );
});

test("role updates accept only strict inputs and valid application roles", async () => {
  const user = makeUser();
  const harness = createHarness([user]);
  const admin = createSession(new ObjectId().toHexString(), "admin");

  for (const input of [
    { role: "superadmin" },
    { role: "admin", email: "forged@example.test" },
    { role: "admin", emailVerified: false },
    { role: "admin", password: "forged" },
    {},
  ]) {
    await assert.rejects(
      harness.service.updateRole(user._id.toHexString(), input, admin),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
  assert.equal(harness.updateCalls, 0);

  const updated = await harness.service.updateRole(
    user._id.toHexString(),
    { role: "admin" },
    admin,
  );
  assert.equal(updated.role, "admin");
  assert.equal(harness.updateCalls, 1);
});

test("admins cannot demote themselves and the seller role stays tied to approval", async () => {
  const adminId = new ObjectId();
  const adminUser = makeUser(adminId, { role: "admin" });
  const buyer = makeUser(new ObjectId(), { role: "buyer" });
  const harness = createHarness([adminUser, buyer]);
  const admin = createSession(adminId.toHexString(), "admin");

  await assert.rejects(
    harness.service.updateRole(adminId.toHexString(), { role: "buyer" }, admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  await assert.rejects(
    harness.service.updateRole(buyer._id.toHexString(), { role: "seller" }, admin),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal(harness.updateCalls, 0);

  const unchangedAdmin = await harness.service.updateRole(
    adminId.toHexString(),
    { role: "admin" },
    admin,
  );
  assert.equal(unchangedAdmin.role, "admin");
  assert.equal(harness.updateCalls, 0);
});

test("role changes are conditional and database failures propagate", async () => {
  const user = makeUser();
  const admin = createSession(new ObjectId().toHexString(), "admin");
  const conflictHarness = createHarness([user], { updateSucceeds: false });

  await assert.rejects(
    conflictHarness.service.updateRole(
      user._id.toHexString(),
      { role: "admin" },
      admin,
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );

  const databaseError = new Error("private database failure");
  const errorHarness = createHarness([user], { listError: databaseError });
  await assert.rejects(
    errorHarness.service.list({}, admin),
    (error: unknown) => error === databaseError,
  );
});

test("only authenticated admins can use management services", async () => {
  const user = makeUser();
  const harness = createHarness([user]);

  for (const session of [
    null,
    createSession("buyer-id", "buyer"),
    createSession("seller-id", "seller"),
  ]) {
    const expectedStatus = session ? 403 : 401;
    await assert.rejects(
      harness.service.list({}, session),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
    await assert.rejects(
      harness.service.getById(user._id.toHexString(), session),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
    await assert.rejects(
      harness.service.updateRole(
        user._id.toHexString(),
        { role: "admin" },
        session,
      ),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === expectedStatus,
    );
  }
});
