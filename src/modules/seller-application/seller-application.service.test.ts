import assert from "node:assert/strict";
import { MongoServerError, ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { SellerApplicationRecord } from "./seller-application.model.js";
import type {
  SellerApplicationRepository,
  SellerApplicationReviewUpdate,
} from "./seller-application.repository.js";
import {
  createSellerApplicationService,
  type SellerApplicationReviewTransaction,
  type SellerApplicationTransactionRunner,
} from "./seller-application.service.js";
import type { SellerRoleRepository } from "./seller-role.repository.js";
import type { SellerApplicationRepositoryCreateInput } from "./seller-application.validation.js";

const applicantId = "better-auth-applicant-123";
const adminId = "better-auth-admin-456";
const validSubmission = {
  fullName: "Ayesha Rahman",
  phone: "+880 1712-345678",
  address: "12 Example Road, Dhaka",
  reason:
    "I want to offer quality products to customers in my community.",
};

function makeRecord(
  overrides: Partial<SellerApplicationRecord> = {},
): SellerApplicationRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    userId: applicantId,
    fullName: validSubmission.fullName,
    phone: validSubmission.phone,
    address: validSubmission.address,
    reason: validSubmission.reason,
    status: "pending",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeHarness(
  initialApplications: SellerApplicationRecord[],
  rollbackOnFailure = true,
  indexError?: Error,
) {
  const applications = [...initialApplications];
  const userRoles = new Map<string, string>([[applicantId, "buyer"]]);
  let indexCalls = 0;

  async function findById(id: ObjectId) {
    return applications.find((application) => application._id.equals(id)) ?? null;
  }

  async function updatePendingById(
    id: ObjectId,
    update: SellerApplicationReviewUpdate,
  ): Promise<boolean> {
    const index = applications.findIndex(
      (application) =>
        application._id.equals(id) && application.status === "pending",
    );
    if (index < 0) {
      return false;
    }

    const application = applications[index];
    if (!application) {
      return false;
    }

    applications[index] = {
      ...application,
      status: update.status,
      reviewedBy: update.reviewedBy,
      reviewedAt: update.reviewedAt,
      updatedAt: update.reviewedAt,
      ...(update.status === "rejected"
        ? { rejectionReason: update.rejectionReason }
        : {}),
    };
    return true;
  }

  const repository: SellerApplicationRepository = {
    async create(input: SellerApplicationRepositoryCreateInput) {
      const id = new ObjectId();
      const now = new Date();
      applications.push({
        ...input,
        _id: id,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      });
      return id;
    },
    findById,
    async findByUserId(userId) {
      return applications.filter(
        (application) => application.userId === userId,
      );
    },
    async list(input) {
      return {
        items: applications.filter(
          (application) =>
            input.status === undefined || application.status === input.status,
        ),
        page: input.page,
        pageSize: input.pageSize,
        totalItems: applications.length,
      };
    },
    updatePendingById,
    async ensureIndexes() {
      indexCalls += 1;
      if (indexError) {
        throw indexError;
      }
    },
  };

  const roleRepository: SellerRoleRepository = {
    async promoteToSeller(userId) {
      if (!userRoles.has(userId)) {
        return false;
      }
      userRoles.set(userId, "seller");
      return true;
    },
  };

  const runTransaction: SellerApplicationTransactionRunner = async (
    operation,
  ) => {
    const applicationSnapshot = applications.map((application) => ({
      ...application,
    }));
    const roleSnapshot = new Map(userRoles);
    const transaction: SellerApplicationReviewTransaction = {
      applications: { findById, updatePendingById },
      sellerRoles: roleRepository,
    };

    try {
      return await operation(transaction);
    } catch (error) {
      if (rollbackOnFailure) {
        applications.splice(0, applications.length, ...applicationSnapshot);
        userRoles.clear();
        for (const [userId, role] of roleSnapshot) {
          userRoles.set(userId, role);
        }
      }
      throw error;
    }
  };

  return {
    applications,
    repository,
    runTransaction,
    userRoles,
    service: createSellerApplicationService(repository, runTransaction),
    get indexCalls() {
      return indexCalls;
    },
  };
}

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

function adminReviewer(id = adminId): AuthSession {
  return createSession(id, "admin");
}

test("submission derives userId from the authenticated applicant", async () => {
  const harness = makeHarness([]);
  const id = await harness.service.submit(
    createSession(applicantId, "buyer"),
    validSubmission,
  );
  await harness.service.submit(
    createSession("better-auth-applicant-789", "buyer"),
    validSubmission,
  );
  const application = await harness.repository.findById(id);

  assert.equal(application?.userId, applicantId);
  assert.equal(application?.status, "pending");
  assert.equal(harness.indexCalls, 1);
});

test("only buyers may submit and duplicate pending applications return conflict", async () => {
  const harness = makeHarness([]);
  await assert.rejects(
    harness.service.submit(createSession(applicantId, "seller"), validSubmission),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  await assert.rejects(
    harness.service.submit(createSession(applicantId, "admin"), validSubmission),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );

  harness.repository.create = async () => {
    throw new MongoServerError({
      message: "duplicate pending application",
      code: 11000,
      keyPattern: { userId: 1 },
    });
  };
  await assert.rejects(
    harness.service.submit(createSession(applicantId, "buyer"), validSubmission),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
});

test("applicants see only their own history and admins default to the pending queue", async () => {
  const ownApplication = makeRecord();
  const otherApplication = makeRecord({
    userId: "another-buyer-id",
    status: "approved",
  });
  const harness = makeHarness([ownApplication, otherApplication]);

  const mine = await harness.service.mine(createSession(applicantId, "seller"));
  assert.deepEqual(mine.map((application) => application.userId), [applicantId]);

  const pending = await harness.service.list({}, adminReviewer());
  assert.deepEqual(
    pending.items.map((application) => application._id),
    [ownApplication._id],
  );
  assert.equal(pending.totalPages, 1);
  const approved = await harness.service.list(
    { status: "approved" },
    adminReviewer(),
  );
  assert.deepEqual(
    approved.items.map((application) => application._id),
    [otherApplication._id],
  );
  assert.equal((await harness.service.getById(
    ownApplication._id.toHexString(),
    adminReviewer(),
  ))._id.toHexString(), ownApplication._id.toHexString());

  await assert.rejects(
    harness.service.list({}, createSession(applicantId, "buyer")),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  await assert.rejects(
    harness.service.getById("invalid-id", adminReviewer()),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
});

test("failed index initialization blocks writes and can be retried", async () => {
  const indexError = new Error("index creation failed");
  const harness = makeHarness([], true, indexError);

  await assert.rejects(
    harness.service.submit(createSession(applicantId, "buyer"), validSubmission),
    indexError,
  );
  await assert.rejects(
    harness.service.submit(createSession(applicantId, "buyer"), validSubmission),
    indexError,
  );

  assert.equal(harness.indexCalls, 2);
  assert.equal(harness.applications.length, 0);
});

test("admins approve applications and promote the corresponding Better Auth user", async () => {
  const application = makeRecord();
  const harness = makeHarness([application]);

  const result = await harness.service.approve(
    { applicationId: application._id.toHexString() },
    adminReviewer(),
  );

  assert.equal(result.status, "approved");
  assert.equal(result.reviewedBy, adminId);
  assert.ok(result.reviewedAt instanceof Date);
  assert.equal(harness.userRoles.get(applicantId), "seller");
  assert.equal(harness.userRoles.get(adminId), undefined);
});

test("rejection records the admin, time, and required reason without changing role", async () => {
  const application = makeRecord();
  const harness = makeHarness([application]);
  const rejectionReason =
    "The application does not include enough evidence of product sourcing.";

  const result = await harness.service.reject(
    {
      applicationId: application._id.toHexString(),
      rejectionReason,
    },
    adminReviewer(),
  );

  assert.equal(result.status, "rejected");
  assert.equal(result.reviewedBy, adminId);
  assert.ok(result.reviewedAt instanceof Date);
  assert.equal(result.rejectionReason, rejectionReason);
  assert.equal(harness.userRoles.get(applicantId), "buyer");
  await assert.rejects(
    harness.service.reject(
      {
        applicationId: application._id.toHexString(),
        rejectionReason,
      },
      adminReviewer(),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
});

test("unauthenticated and non-admin reviewers are rejected", async () => {
  const application = makeRecord();
  const harness = makeHarness([application]);
  const approval = { applicationId: application._id.toHexString() };

  await assert.rejects(
    harness.service.approve(approval, null),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 401,
  );
  await assert.rejects(
    harness.service.approve(
      approval,
      createSession("buyer-user", "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  await assert.rejects(
    harness.service.reject(
      {
        ...approval,
        rejectionReason:
          "The application does not include enough evidence of product sourcing.",
      },
      createSession("buyer-user", "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal((await harness.repository.findById(application._id))?.status, "pending");
});

test("an admin cannot review their own application", async () => {
  const application = makeRecord({ userId: adminId });
  const harness = makeHarness([application]);

  await assert.rejects(
    harness.service.approve(
      { applicationId: application._id.toHexString() },
      adminReviewer(adminId),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  await assert.rejects(
    harness.service.reject(
      {
        applicationId: application._id.toHexString(),
        rejectionReason:
          "The application does not include enough evidence of product sourcing.",
      },
      adminReviewer(adminId),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal((await harness.repository.findById(application._id))?.status, "pending");
});

test("duplicate decisions conflict and concurrent reviews have one winner", async () => {
  const application = makeRecord();
  const sequential = makeHarness([application]);
  await sequential.service.approve(
    { applicationId: application._id.toHexString() },
    adminReviewer(),
  );
  await assert.rejects(
    sequential.service.approve(
      { applicationId: application._id.toHexString() },
      adminReviewer(),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  await assert.rejects(
    sequential.service.reject(
      {
        applicationId: application._id.toHexString(),
        rejectionReason:
          "The application does not include enough evidence of product sourcing.",
      },
      adminReviewer(),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );

  const concurrentApplication = makeRecord();
  const concurrent = makeHarness([concurrentApplication], false);
  const outcomes = await Promise.allSettled([
    concurrent.service.approve(
      { applicationId: concurrentApplication._id.toHexString() },
      adminReviewer(),
    ),
    concurrent.service.reject(
      {
        applicationId: concurrentApplication._id.toHexString(),
        rejectionReason:
          "The application does not include enough evidence of product sourcing.",
      },
      adminReviewer(),
    ),
  ]);
  assert.equal(
    outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    1,
  );
  assert.equal(
    outcomes.filter((outcome) => outcome.status === "rejected").length,
    1,
  );
  assert.notEqual(concurrent.applications[0]?.status, "pending");
});

test("failed role promotion rolls back the application decision", async () => {
  const application = makeRecord({ userId: "missing-user-account" });
  const harness = makeHarness([application]);

  await assert.rejects(
    harness.service.approve(
      { applicationId: application._id.toHexString() },
      adminReviewer(),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal((await harness.repository.findById(application._id))?.status, "pending");
});

test("untrusted submission fields cannot override the authenticated applicant", async () => {
  const harness = makeHarness([]);

  await assert.rejects(
    harness.service.submit(
      createSession(applicantId, "buyer"),
      { ...validSubmission, userId: "forged-user-id" },
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  assert.equal(harness.applications.length, 0);
});
