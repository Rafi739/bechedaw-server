import {
  MongoServerError,
  type Db,
  type MongoClient,
  type ObjectId,
} from "mongodb";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import { HttpError } from "../../utils/http-error.js";
import type {
  SellerApplication,
  SellerApplicationRecord,
} from "./seller-application.model.js";
import {
  createSellerApplicationRepository,
  type SellerApplicationRepository,
} from "./seller-application.repository.js";
import {
  createSellerRoleRepository,
  type BetterAuthUserRoleDocument,
  BETTER_AUTH_USER_COLLECTION,
  type SellerRoleRepository,
} from "./seller-role.repository.js";
import { mongoObjectIdSchema } from "../shared/validation.js";
import {
  sellerApplicationApprovalSchema,
  sellerApplicationListSchema,
  sellerApplicationRejectionSchema,
  sellerApplicationRepositoryCreateSchema,
  sellerApplicationSubmissionSchema,
} from "./seller-application.validation.js";
import type { SellerApplicationListInput } from "./seller-application.validation.js";
import type { SellerApplicationPage } from "./seller-application.repository.js";

type ReviewApplicationRepository = Pick<
  SellerApplicationRepository,
  "findById" | "updatePendingById"
>;

export interface SellerApplicationReviewTransaction {
  applications: ReviewApplicationRepository;
  sellerRoles: SellerRoleRepository;
}

export type SellerApplicationTransactionRunner = <Result extends object>(
  operation: (
    transaction: SellerApplicationReviewTransaction,
  ) => Promise<Result>,
) => Promise<Result>;

function assertReviewer(
  reviewer: AuthSession | null | undefined,
): asserts reviewer is AuthSession {
  if (!reviewer || !reviewer.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }

  if (
    !isUserRole(reviewer.user.role) ||
    reviewer.user.role !== "admin"
  ) {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function assertAuthenticated(
  applicant: AuthSession | null | undefined,
): asserts applicant is AuthSession {
  if (!applicant || !applicant.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }
}

function assertBuyer(
  applicant: AuthSession | null | undefined,
): asserts applicant is AuthSession {
  assertAuthenticated(applicant);
  if (!isUserRole(applicant.user.role) || applicant.user.role !== "buyer") {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function invalidInput(message: string): never {
  throw new HttpError(400, message);
}

function isPendingApplicationDuplicate(error: unknown): boolean {
  if (
    !(error instanceof MongoServerError) ||
    error.code !== 11000 ||
    error.keyPattern === undefined
  ) {
    return false;
  }

  const keys = Object.keys(error.keyPattern);
  return keys.length === 1 && keys[0] === "userId";
}

export function createSellerApplicationService(
  repository: SellerApplicationRepository,
  runTransaction: SellerApplicationTransactionRunner,
) {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (!indexInitialization) {
      indexInitialization = repository.ensureIndexes().catch((error: unknown) => {
        indexInitialization = undefined;
        throw error;
      });
    }

    return indexInitialization;
  }

  async function reviewPendingApplication(
    applicationId: ObjectId,
    reviewer: AuthSession,
    decision:
      | { status: "approved" }
      | { status: "rejected"; rejectionReason: string },
  ) {
    await ensureIndexesInitialized();

    return runTransaction(async (transaction) => {
      const application =
        await transaction.applications.findById(applicationId);

      if (!application) {
        throw new HttpError(404, "Seller application not found");
      }

      if (application.userId === reviewer.user.id) {
        throw new HttpError(
          403,
          "Applicants cannot review their own applications",
        );
      }

      if (application.status !== "pending") {
        throw new HttpError(409, "Seller application is no longer pending");
      }

      const reviewedAt = new Date();
      const update =
        decision.status === "approved"
          ? {
              status: "approved" as const,
              reviewedBy: reviewer.user.id,
              reviewedAt,
            }
          : {
              status: "rejected" as const,
              reviewedBy: reviewer.user.id,
              reviewedAt,
              rejectionReason: decision.rejectionReason,
            };

      const updated =
        await transaction.applications.updatePendingById(applicationId, update);

      if (!updated) {
        throw new HttpError(409, "Seller application is no longer pending");
      }

      if (
        decision.status === "approved" &&
        !(await transaction.sellerRoles.promoteToSeller(application.userId))
      ) {
        throw new HttpError(409, "Applicant account could not be promoted");
      }

      const reviewedApplication =
        await transaction.applications.findById(applicationId);

      if (!reviewedApplication) {
        throw new HttpError(500, "Seller application review could not be completed");
      }

      return reviewedApplication;
    });
  }

  return {
    async submit(
      applicant: AuthSession | null | undefined,
      input: unknown,
    ): Promise<ObjectId> {
      assertBuyer(applicant);

      const submission = sellerApplicationSubmissionSchema.safeParse(input);
      if (!submission.success) {
        invalidInput("Invalid seller application submission");
      }

      const trustedInput = sellerApplicationRepositoryCreateSchema.safeParse({
        ...submission.data,
        userId: applicant.user.id,
      });
      if (!trustedInput.success) {
        throw new HttpError(401, "Authentication required");
      }

      await ensureIndexesInitialized();

      try {
        return await repository.create(trustedInput.data);
      } catch (error) {
        if (isPendingApplicationDuplicate(error)) {
          throw new HttpError(
            409,
            "A pending seller application already exists",
          );
        }

        throw error;
      }
    },

    async mine(
      applicant: AuthSession | null | undefined,
    ): Promise<SellerApplicationRecord[]> {
      assertAuthenticated(applicant);
      await ensureIndexesInitialized();
      return repository.findByUserId(applicant.user.id);
    },

    async list(
      input: unknown,
      admin: AuthSession | null | undefined,
    ): Promise<SellerApplicationPage & { totalPages: number }> {
      assertReviewer(admin);
      const query = sellerApplicationListSchema.safeParse(input);
      if (!query.success) {
        invalidInput("Invalid seller application query");
      }

      await ensureIndexesInitialized();
      const listInput: SellerApplicationListInput = {
        ...query.data,
        status: query.data.status ?? "pending",
      };
      const page = await repository.list(listInput);
      return {
        ...page,
        totalPages: Math.ceil(page.totalItems / page.pageSize),
      };
    },

    async getById(
      id: unknown,
      admin: AuthSession | null | undefined,
    ): Promise<SellerApplicationRecord> {
      assertReviewer(admin);
      const parsedId = mongoObjectIdSchema.safeParse(id);
      if (!parsedId.success) {
        throw new HttpError(400, "Invalid seller application ID");
      }

      await ensureIndexesInitialized();
      const application = await repository.findById(parsedId.data);
      if (!application) {
        throw new HttpError(404, "Seller application not found");
      }

      return application;
    },

    async approve(
      input: unknown,
      reviewer: AuthSession | null | undefined,
    ) {
      assertReviewer(reviewer);
      const approval = sellerApplicationApprovalSchema.safeParse(input);
      if (!approval.success) {
        invalidInput("Invalid seller application approval input");
      }

      return reviewPendingApplication(
        approval.data.applicationId,
        reviewer,
        { status: "approved" },
      );
    },

    async reject(
      input: unknown,
      reviewer: AuthSession | null | undefined,
    ) {
      assertReviewer(reviewer);
      const rejection = sellerApplicationRejectionSchema.safeParse(input);
      if (!rejection.success) {
        invalidInput("Invalid seller application rejection input");
      }

      return reviewPendingApplication(
        rejection.data.applicationId,
        reviewer,
        {
          status: "rejected",
          rejectionReason: rejection.data.rejectionReason,
        },
      );
    },
  };
}

export type SellerApplicationService = ReturnType<
  typeof createSellerApplicationService
>;

export function createMongoSellerApplicationTransactionRunner(
  client: MongoClient,
  database: Db,
): SellerApplicationTransactionRunner {
  const applicationCollection =
    database.collection<SellerApplication>("sellerApplications");
  const userRoleCollection = database.collection<BetterAuthUserRoleDocument>(
    BETTER_AUTH_USER_COLLECTION,
  );

  return async <Result extends object>(
    operation: (
      transaction: SellerApplicationReviewTransaction,
    ) => Promise<Result>,
  ): Promise<Result> => {
    const session = client.startSession();

    try {
      const result = await session.withTransaction(async () => {
        const applicationRepository = createSellerApplicationRepository(
          applicationCollection,
          session,
        );
        const sellerRoleRepository = createSellerRoleRepository(
          userRoleCollection,
          session,
        );

        return operation({
          applications: applicationRepository,
          sellerRoles: sellerRoleRepository,
        });
      });

      if (result === undefined) {
        throw new Error("MongoDB transaction completed without a result.");
      }

      return result;
    } finally {
      await session.endSession();
    }
  };
}

let sellerApplicationServicePromise:
  | Promise<SellerApplicationService>
  | undefined;

async function initializeSellerApplicationService(): Promise<SellerApplicationService> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createSellerApplicationService(
    createSellerApplicationRepository(
      database.collection<SellerApplication>("sellerApplications"),
    ),
    createMongoSellerApplicationTransactionRunner(database.client, database),
  );
}

export function getSellerApplicationService(): Promise<SellerApplicationService> {
  if (!sellerApplicationServicePromise) {
    sellerApplicationServicePromise = initializeSellerApplicationService().catch(
      (error: unknown) => {
        sellerApplicationServicePromise = undefined;
        throw error;
      },
    );
  }

  return sellerApplicationServicePromise;
}
