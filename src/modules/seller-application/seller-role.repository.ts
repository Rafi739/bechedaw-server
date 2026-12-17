import type {
  ClientSession,
  Filter,
  UpdateFilter,
} from "mongodb";
import { mongoObjectIdSchema } from "../shared/validation.js";

export const BETTER_AUTH_USER_COLLECTION = "user";

export type BetterAuthUserRoleDocument = {
  role?: string | undefined;
};

export interface BetterAuthUserRoleCollectionPort {
  updateOne(
    filter: Filter<BetterAuthUserRoleDocument>,
    update: UpdateFilter<BetterAuthUserRoleDocument>,
    options?: { session?: ClientSession },
  ): Promise<{ matchedCount: number }>;
}

export interface SellerRoleRepository {
  promoteToSeller(userId: string): Promise<boolean>;
}

export function createSellerRoleRepository(
  collection: BetterAuthUserRoleCollectionPort,
  session?: ClientSession,
): SellerRoleRepository {
  return {
    async promoteToSeller(userId): Promise<boolean> {
      const parsedId = mongoObjectIdSchema.safeParse(userId);
      if (!parsedId.success) {
        return false;
      }

      const filter: Filter<BetterAuthUserRoleDocument> = {
        _id: parsedId.data,
      };
      const update: UpdateFilter<BetterAuthUserRoleDocument> = {
        $set: { role: "seller" },
      };
      const result = await collection.updateOne(
        filter,
        update,
        session ? { session } : undefined,
      );

      return result.matchedCount > 0;
    },
  };
}
