import { MongoServerError, type ObjectId } from "mongodb";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import { mongoObjectIdSchema } from "../shared/validation.js";
import { HttpError } from "../../utils/http-error.js";
import type { ListingRecord } from "./listing.model.js";
import {
  getListingRepository,
  type ListingPage,
  type ListingRepository,
} from "./listing.repository.js";
import {
  listingApprovalInputSchema,
  listingSellerIdSchema,
  listingListQuerySchema,
  listingModerationQueueQuerySchema,
  listingRejectionInputSchema,
  listingSellerCreateSchema,
  listingSellerUpdateSchema,
  type ListingRepositoryCreateInput,
} from "./listing.validation.js";
import type { ListingModerationUpdate } from "./listing.repository.js";

export interface ListingService {
  listPublic(input: unknown): Promise<ListingPage>;
  getPublicById(id: unknown): Promise<ListingRecord>;
  listModerationQueue(
    input: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<ListingPage>;
  getModerationDetail(
    id: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<ListingRecord>;
  approveModeration(
    id: unknown,
    input: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<ListingRecord>;
  rejectModeration(
    id: unknown,
    input: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<ListingRecord>;
  create(
    input: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<ListingRecord>;
  update(
    id: unknown,
    input: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<ListingRecord>;
  delete(
    id: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<void>;
}

function assertSeller(
  seller: AuthSession | null | undefined,
): asserts seller is AuthSession {
  if (!seller || !seller.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }

  if (!isUserRole(seller.user.role) || seller.user.role !== "seller") {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function assertAdmin(
  admin: AuthSession | null | undefined,
): asserts admin is AuthSession {
  if (!admin || !admin.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }

  if (!isUserRole(admin.user.role) || admin.user.role !== "admin") {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function parseListingId(id: unknown): ObjectId {
  const parsed = mongoObjectIdSchema.safeParse(id);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid listing ID");
  }

  return parsed.data;
}

function isDuplicateSlug(error: unknown): boolean {
  if (!(error instanceof MongoServerError) || error.code !== 11000) {
    return false;
  }

  const keyPattern = error.keyPattern;
  return (
    keyPattern !== undefined &&
    Object.keys(keyPattern).length === 1 &&
    Object.keys(keyPattern)[0] === "slug"
  );
}

async function mapDuplicateSlug<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isDuplicateSlug(error)) {
      throw new HttpError(409, "A listing with this slug already exists");
    }

    throw error;
  }
}

export function createListingService(
  repository: ListingRepository,
): ListingService {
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

  async function reviewDraft(
    id: ObjectId,
    admin: AuthSession,
    decision:
      | { status: "active" }
      | { status: "rejected"; rejectionReason: string },
  ): Promise<ListingRecord> {
    await ensureIndexesInitialized();

    const reviewedAt = new Date();
    const update: ListingModerationUpdate =
      decision.status === "active"
        ? {
            status: "active",
            reviewedBy: admin.user.id,
            reviewedAt,
          }
        : {
            status: "rejected",
            reviewedBy: admin.user.id,
            reviewedAt,
            rejectionReason: decision.rejectionReason,
          };
    const updated = await repository.reviewDraftById(id, update);
    if (!updated) {
      throw new HttpError(409, "Listing is no longer awaiting moderation");
    }

    const listing = await repository.findById(id);
    if (!listing) {
      throw new HttpError(404, "Listing not found");
    }

    return listing;
  }

  return {
    async listPublic(input) {
      const parsed = listingListQuerySchema.safeParse(input);
      if (!parsed.success) {
        throw new HttpError(400, "Invalid listing query");
      }

      await ensureIndexesInitialized();
      return repository.listPublic(parsed.data);
    },

    async getPublicById(id) {
      const listingId = parseListingId(id);
      await ensureIndexesInitialized();
      const listing = await repository.findPublicById(listingId);
      if (!listing) {
        throw new HttpError(404, "Listing not found");
      }

      return listing;
    },

    async listModerationQueue(input, admin) {
      assertAdmin(admin);
      const parsed = listingModerationQueueQuerySchema.safeParse(input);
      if (!parsed.success) {
        throw new HttpError(400, "Invalid moderation queue query");
      }

      await ensureIndexesInitialized();
      return repository.listModerationQueue(parsed.data);
    },

    async getModerationDetail(id, admin) {
      assertAdmin(admin);
      const listingId = parseListingId(id);
      await ensureIndexesInitialized();
      const listing = await repository.findModerationById(listingId);
      if (!listing) {
        throw new HttpError(404, "Listing not found");
      }

      return listing;
    },

    async approveModeration(id, input, admin) {
      assertAdmin(admin);
      const listingId = parseListingId(id);
      const approval = listingApprovalInputSchema.safeParse(input);
      if (!approval.success) {
        throw new HttpError(400, "Invalid listing approval input");
      }

      return reviewDraft(listingId, admin, { status: "active" });
    },

    async rejectModeration(id, input, admin) {
      assertAdmin(admin);
      const listingId = parseListingId(id);
      const rejection = listingRejectionInputSchema.safeParse(input);
      if (!rejection.success) {
        throw new HttpError(400, "Invalid listing rejection input");
      }

      return reviewDraft(listingId, admin, {
        status: "rejected",
        rejectionReason: rejection.data.rejectionReason,
      });
    },

    async create(input, seller) {
      assertSeller(seller);

      const submission = listingSellerCreateSchema.safeParse(input);
      if (!submission.success) {
        throw new HttpError(400, "Invalid listing input");
      }

      const sellerId = listingSellerIdSchema.safeParse(seller.user.id);
      if (!sellerId.success) {
        throw new HttpError(401, "Authentication required");
      }
      const trustedInput: ListingRepositoryCreateInput = {
        ...submission.data,
        sellerId: sellerId.data,
        status: "draft",
      };

      await ensureIndexesInitialized();

      const id = await mapDuplicateSlug(() =>
        repository.create(trustedInput),
      );
      const listing = await repository.findById(id);
      if (!listing) {
        throw new HttpError(500, "Listing could not be created");
      }

      return listing;
    },

    async update(id, input, seller) {
      assertSeller(seller);
      const listingId = parseListingId(id);
      const patch = listingSellerUpdateSchema.safeParse(input);
      if (!patch.success) {
        throw new HttpError(400, "Invalid listing update");
      }

      await ensureIndexesInitialized();

      const updated = await mapDuplicateSlug(() =>
        repository.updateOwnedById(listingId, seller.user.id, patch.data),
      );
      if (!updated) {
        throw new HttpError(404, "Listing not found");
      }

      const listing = await repository.findById(listingId);
      if (!listing) {
        throw new HttpError(404, "Listing not found");
      }

      return listing;
    },

    async delete(id, seller) {
      assertSeller(seller);
      const listingId = parseListingId(id);

      await ensureIndexesInitialized();

      const deleted = await repository.deleteOwnedById(
        listingId,
        seller.user.id,
      );
      if (!deleted) {
        throw new HttpError(404, "Listing not found");
      }
    },
  };
}

type ListingServiceInstance = ReturnType<typeof createListingService>;

let listingServicePromise: Promise<ListingServiceInstance> | undefined;

async function initializeListingService(): Promise<ListingServiceInstance> {
  return createListingService(await getListingRepository());
}

export function getListingService(): Promise<ListingServiceInstance> {
  if (!listingServicePromise) {
    listingServicePromise = initializeListingService().catch(
      (error: unknown) => {
        listingServicePromise = undefined;
        throw error;
      },
    );
  }

  return listingServicePromise;
}
