import type {
  CreateIndexesOptions,
  Document,
  Filter,
  FindOptions,
  IndexSpecification,
  ObjectId,
  UpdateFilter,
} from "mongodb";
import { BETTER_AUTH_USER_COLLECTION } from "../seller-application/seller-role.repository.js";
import type { UserManagementListQuery } from "./user-management.validation.js";

export interface BetterAuthUserRecord {
  _id: ObjectId;
  name: string;
  email: string;
  emailVerified: boolean;
  role?: string | undefined;
  createdAt: Date;
}

export interface UserManagementCursor {
  toArray(): Promise<BetterAuthUserRecord[]>;
}

export interface UserManagementCollectionPort {
  findOne(
    filter: Filter<BetterAuthUserRecord>,
    options?: FindOptions,
  ): Promise<BetterAuthUserRecord | null>;
  find(
    filter: Filter<BetterAuthUserRecord>,
    options?: FindOptions,
  ): UserManagementCursor;
  countDocuments(filter: Filter<BetterAuthUserRecord>): Promise<number>;
  updateOne(
    filter: Filter<BetterAuthUserRecord>,
    update: UpdateFilter<BetterAuthUserRecord>,
  ): Promise<{ matchedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface UserManagementPage {
  items: BetterAuthUserRecord[];
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
}

export interface UserManagementRepository {
  findById(id: ObjectId): Promise<BetterAuthUserRecord | null>;
  list(input: UserManagementListQuery): Promise<UserManagementPage>;
  updateRoleIfCurrent(
    id: ObjectId,
    expectedRole: string | undefined,
    role: string,
  ): Promise<boolean>;
  ensureIndexes(): Promise<void>;
}

const safeUserProjection = {
  _id: 1,
  name: 1,
  email: 1,
  emailVerified: 1,
  createdAt: 1,
  role: 1,
} satisfies Document;

const userManagementIndexes = [
  {
    index: { createdAt: -1, _id: -1 },
    options: { name: "admin_users_created_id" },
  },
  {
    index: { role: 1, createdAt: -1, _id: -1 },
    options: { name: "admin_users_role_created_id" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function createUserManagementRepository(
  collection: UserManagementCollectionPort,
): UserManagementRepository {
  return {
    findById(id): Promise<BetterAuthUserRecord | null> {
      return collection.findOne(
        { _id: id },
        { projection: safeUserProjection },
      );
    },

    async list(input): Promise<UserManagementPage> {
      const filter: Filter<BetterAuthUserRecord> = {};
      if (input.role) {
        filter.role = input.role;
      }
      if (input.search) {
        const search = new RegExp(escapeRegex(input.search), "i");
        filter.$or = [{ name: search }, { email: search }];
      }

      const skip = (input.page - 1) * input.limit;
      const [items, totalItems] = await Promise.all([
        collection
          .find(filter, {
            projection: safeUserProjection,
            sort: { createdAt: -1, _id: -1 },
            skip,
            limit: input.limit,
          })
          .toArray(),
        collection.countDocuments(filter),
      ]);

      return {
        items,
        page: input.page,
        limit: input.limit,
        totalItems,
        totalPages: Math.ceil(totalItems / input.limit),
      };
    },

    async updateRoleIfCurrent(id, expectedRole, role): Promise<boolean> {
      const filter: Filter<BetterAuthUserRecord> =
        expectedRole === undefined
          ? { _id: id, role: { $exists: false } }
          : { _id: id, role: expectedRole };
      const update: UpdateFilter<BetterAuthUserRecord> = {
        $set: { role },
      };
      const result = await collection.updateOne(filter, update);
      return result.matchedCount > 0;
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of userManagementIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getUserManagementRepository(): Promise<UserManagementRepository> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createUserManagementRepository(
    database.collection<BetterAuthUserRecord>(BETTER_AUTH_USER_COLLECTION),
  );
}
