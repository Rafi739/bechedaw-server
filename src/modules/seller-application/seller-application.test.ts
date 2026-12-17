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
import type {
  SellerApplication,
  SellerApplicationRecord,
} from "./seller-application.model.js";
import {
  createSellerApplicationRepository,
  type SellerApplicationCollectionPort,
  type SellerApplicationReviewUpdate,
} from "./seller-application.repository.js";
import {
  BETTER_AUTH_USER_COLLECTION,
  createSellerRoleRepository,
  type BetterAuthUserRoleCollectionPort,
} from "./seller-role.repository.js";
import {
  sellerApplicationApprovalSchema,
  sellerApplicationListSchema,
  sellerApplicationRejectionSchema,
  sellerApplicationRepositoryCreateSchema,
  sellerApplicationSubmissionSchema,
} from "./seller-application.validation.js";

const validSubmission = {
  fullName: "Ayesha Rahman",
  phone: "+880 1712-345678",
  address: "12 Example Road, Dhaka",
  reason:
    "I want to offer quality products to customers in my community.",
} as const;

function makeRecord(
  overrides: Partial<SellerApplicationRecord> = {},
): SellerApplicationRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    userId: "better-auth-user-123",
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

function createCollection(
  overrides: Partial<SellerApplicationCollectionPort> = {},
): SellerApplicationCollectionPort {
  return {
    async insertOne() {
      return { insertedId: new ObjectId() };
    },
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
    async createIndex(_index, options) {
      return options?.name ?? "unnamed-index";
    },
    ...overrides,
  };
}

test("public seller submission validates fields and rejects privileged fields", () => {
  const submission = sellerApplicationSubmissionSchema.parse(validSubmission);
  assert.equal(submission.fullName, validSubmission.fullName);

  for (const [field, value] of [
    ["userId", "some-user"],
    ["status", "approved"],
    ["reviewedBy", "admin-user"],
    ["reviewedAt", new Date()],
  ] as const) {
    assert.equal(
      sellerApplicationSubmissionSchema.safeParse({
        ...validSubmission,
        [field]: value,
      }).success,
      false,
    );
  }

  assert.equal(
    sellerApplicationSubmissionSchema.safeParse({
      ...validSubmission,
      phone: "not a phone",
    }).success,
    false,
  );
  assert.equal(
    sellerApplicationSubmissionSchema.safeParse({
      ...validSubmission,
      reason: "Too short",
    }).success,
    false,
  );
  assert.equal(
    sellerApplicationRepositoryCreateSchema.safeParse({
      ...validSubmission,
      userId: "  ",
    }).success,
    false,
  );
});

test("approval and rejection inputs validate IDs and require a meaningful reason", () => {
  const applicationId = new ObjectId();
  const approval = sellerApplicationApprovalSchema.parse({
    applicationId: applicationId.toHexString(),
  });
  assert.equal(approval.applicationId.toHexString(), applicationId.toHexString());
  assert.equal(
    JSON.stringify(approval.applicationId),
    JSON.stringify(applicationId.toHexString()),
  );
  assert.equal(
    sellerApplicationApprovalSchema.safeParse({
      applicationId: applicationId.toHexString(),
      status: "approved",
    }).success,
    false,
  );

  assert.equal(
    sellerApplicationRejectionSchema.safeParse({
      applicationId: applicationId.toHexString(),
      rejectionReason: "Not enough detail",
    }).success,
    false,
  );
  assert.equal(
    sellerApplicationRejectionSchema.safeParse({
      applicationId: applicationId.toHexString(),
      rejectionReason:
        "The application does not include enough evidence of product sourcing.",
    }).success,
    true,
  );
});

test("one pending application per user is enforced while rejected users may reapply", async () => {
  const records: SellerApplicationRecord[] = [];
  const collection = createCollection({
    async insertOne(document: OptionalUnlessRequiredId<SellerApplication>) {
      if (
        document.status === "pending" &&
        records.some(
          (record) =>
            record.userId === document.userId && record.status === "pending",
        )
      ) {
        throw new Error("duplicate pending application");
      }

      const insertedId = new ObjectId();
      records.push({ ...document, _id: insertedId });
      return { insertedId };
    },
    async updateOne(
      filter: Filter<SellerApplication>,
      update: UpdateFilter<SellerApplication>,
    ) {
      const id = filter._id;
      const record =
        id instanceof ObjectId
          ? records.find(
              (candidate) =>
                candidate._id.equals(id) && candidate.status === "pending",
            )
          : undefined;

      if (!record || !update.$set) {
        return { matchedCount: 0 };
      }

      const changes = update.$set;
      if (changes.status !== undefined) record.status = changes.status;
      if (changes.reviewedBy !== undefined) {
        record.reviewedBy = changes.reviewedBy;
      }
      if (changes.reviewedAt !== undefined) {
        record.reviewedAt = changes.reviewedAt;
      }
      if (changes.rejectionReason !== undefined) {
        record.rejectionReason = changes.rejectionReason;
      }
      if (changes.updatedAt !== undefined) record.updatedAt = changes.updatedAt;

      return { matchedCount: 1 };
    },
  });
  const repository = createSellerApplicationRepository(collection);
  const input = sellerApplicationRepositoryCreateSchema.parse({
    ...validSubmission,
    userId: "better-auth-user-123",
  });

  const firstId = await repository.create(input);
  await assert.rejects(repository.create(input), /duplicate pending application/);
  assert.equal(
    await repository.updatePendingById(firstId, {
      status: "rejected",
      reviewedBy: "admin-user-456",
      reviewedAt: new Date(),
      rejectionReason:
        "The application does not include enough evidence of product sourcing.",
    }),
    true,
  );

  const secondId = await repository.create(input);
  assert.notEqual(secondId.toHexString(), firstId.toHexString());
  assert.equal(records.length, 2);
  assert.equal(records[0]?.status, "rejected");
  assert.equal(records[1]?.status, "pending");
});

test("repository listing applies status filters, sorting, and pagination", async () => {
  const expectedRecords = [makeRecord()];
  let actualFilter: Filter<SellerApplication> | undefined;
  let actualOptions: FindOptions | undefined;
  let countFilter: Filter<SellerApplication> | undefined;
  const collection = createCollection({
    find(filter, options) {
      actualFilter = filter;
      actualOptions = options;
      return { async toArray() { return expectedRecords; } };
    },
    async countDocuments(filter) {
      countFilter = filter;
      return 12;
    },
  });
  const repository = createSellerApplicationRepository(collection);

  assert.deepEqual(
    await repository.findByUserId(expectedRecords[0]?.userId ?? ""),
    expectedRecords,
  );
  assert.deepEqual(actualFilter, {
    userId: expectedRecords[0]?.userId,
  });
  assert.deepEqual(actualOptions, {
    sort: { createdAt: -1 },
  });

  const page = await repository.list(
    sellerApplicationListSchema.parse({
      page: "2",
      pageSize: "5",
      status: "pending",
    }),
  );

  assert.deepEqual(actualFilter, { status: "pending" });
  assert.deepEqual(countFilter, actualFilter);
  assert.deepEqual(actualOptions, {
    sort: { createdAt: -1, _id: -1 },
    skip: 5,
    limit: 5,
  });
  assert.deepEqual(page, {
    items: expectedRecords,
    page: 2,
    pageSize: 5,
    totalItems: 12,
  });
});

test("repository review updates are conditional on pending status", async () => {
  const applicationId = new ObjectId();
  let actualFilter: Filter<SellerApplication> | undefined;
  let actualUpdate: UpdateFilter<SellerApplication> | undefined;
  let matchedCount = 1;
  const collection = createCollection({
    async updateOne(filter, update) {
      actualFilter = filter;
      actualUpdate = update;
      return { matchedCount };
    },
  });
  const repository = createSellerApplicationRepository(collection);
  const review: SellerApplicationReviewUpdate = {
    status: "approved",
    reviewedBy: "admin-user-456",
    reviewedAt: new Date(),
  };

  assert.equal(await repository.updatePendingById(applicationId, review), true);
  assert.deepEqual(actualFilter, {
    _id: applicationId,
    status: "pending",
  });
  assert.deepEqual(actualUpdate?.$set, {
    status: "approved",
    reviewedBy: "admin-user-456",
    reviewedAt: review.reviewedAt,
    updatedAt: review.reviewedAt,
  });

  matchedCount = 0;
  assert.equal(await repository.updatePendingById(applicationId, review), false);
});

test("repository creates the exact partial unique and listing indexes", async () => {
  const indexes: Array<{
    index: IndexSpecification;
    options: CreateIndexesOptions | undefined;
  }> = [];
  const repository = createSellerApplicationRepository(
    createCollection({
      async createIndex(index, options) {
        indexes.push({ index, options });
        return options?.name ?? "unnamed-index";
      },
    }),
  );

  await repository.ensureIndexes();

  assert.deepEqual(indexes, [
    {
      index: { userId: 1 },
      options: {
        unique: true,
        name: "seller_applications_one_pending_per_user",
        partialFilterExpression: { status: "pending" },
      },
    },
    {
      index: { userId: 1, createdAt: -1 },
      options: { name: "seller_applications_user_created" },
    },
    {
      index: { status: 1, createdAt: -1 },
      options: { name: "seller_applications_status_created" },
    },
  ]);
});

test("Better Auth seller promotion targets the user ID and only sets seller role", async () => {
  const userId = new ObjectId();
  let actualFilter: Filter<{ role?: string | undefined }> | undefined;
  let actualUpdate: UpdateFilter<{ role?: string | undefined }> | undefined;
  let updateCalls = 0;
  const repository = createSellerRoleRepository({
    async updateOne(filter, update) {
      updateCalls += 1;
      actualFilter = filter;
      actualUpdate = update;
      return { matchedCount: 1 };
    },
  } satisfies BetterAuthUserRoleCollectionPort);

  assert.equal(
    BETTER_AUTH_USER_COLLECTION,
    "user",
  );
  assert.equal(await repository.promoteToSeller(userId.toHexString()), true);
  assert.deepEqual(actualFilter, { _id: userId });
  assert.deepEqual(actualUpdate, { $set: { role: "seller" } });
  assert.equal(await repository.promoteToSeller("not-an-object-id"), false);
  assert.equal(updateCalls, 1);
});
