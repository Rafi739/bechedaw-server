import type { ObjectId } from "mongodb";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole, type UserRole } from "../auth/roles.js";
import { mongoObjectIdSchema } from "../shared/validation.js";
import type { BetterAuthUserRecord } from "./user-management.repository.js";
import {
  getUserManagementRepository,
  type UserManagementPage,
  type UserManagementRepository,
} from "./user-management.repository.js";
import {
  userManagementIdSchema,
  userManagementListQuerySchema,
  userManagementRoleUpdateSchema,
} from "./user-management.validation.js";

export interface AdminUserProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole | null;
  createdAt: Date;
  emailVerified: boolean;
}

export interface AdminUserPage {
  items: AdminUserProfile[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface UserManagementService {
  list(
    input: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<AdminUserPage>;
  getById(
    id: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<AdminUserProfile>;
  updateRole(
    id: unknown,
    input: unknown,
    admin: AuthSession | null | undefined,
  ): Promise<AdminUserProfile>;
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

function parseUserId(value: unknown): ObjectId {
  const parsed = userManagementIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid user ID");
  }
  return parsed.data;
}

function toAdminUserProfile(user: BetterAuthUserRecord): AdminUserProfile {
  return {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
    role: isUserRole(user.role) ? user.role : null,
    createdAt: user.createdAt,
    emailVerified: user.emailVerified,
  };
}

function toAdminUserPage(page: UserManagementPage): AdminUserPage {
  return {
    items: page.items.map(toAdminUserProfile),
    pagination: {
      page: page.page,
      limit: page.limit,
      totalItems: page.totalItems,
      totalPages: page.totalPages,
    },
  };
}

export function createUserManagementService(
  repository: UserManagementRepository,
): UserManagementService {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (!indexInitialization) {
      indexInitialization = repository.ensureIndexes().catch(
        (error: unknown) => {
          indexInitialization = undefined;
          throw error;
        },
      );
    }
    return indexInitialization;
  }

  async function findUser(id: ObjectId): Promise<BetterAuthUserRecord> {
    const user = await repository.findById(id);
    if (!user) {
      throw new HttpError(404, "User not found");
    }
    return user;
  }

  return {
    async list(input, admin) {
      assertAdmin(admin);
      const query = userManagementListQuerySchema.safeParse(input);
      if (!query.success) {
        throw new HttpError(400, "Invalid user list query");
      }

      await ensureIndexesInitialized();
      return toAdminUserPage(await repository.list(query.data));
    },

    async getById(id, admin) {
      assertAdmin(admin);
      const userId = parseUserId(id);
      await ensureIndexesInitialized();
      return toAdminUserProfile(await findUser(userId));
    },

    async updateRole(id, input, admin) {
      assertAdmin(admin);
      const userId = parseUserId(id);
      const request = userManagementRoleUpdateSchema.safeParse(input);
      if (!request.success) {
        throw new HttpError(400, "Invalid role update input");
      }

      const adminId = mongoObjectIdSchema.safeParse(admin.user.id);
      if (!adminId.success) {
        throw new HttpError(401, "Authentication required");
      }

      await ensureIndexesInitialized();
      const currentUser = await findUser(userId);
      const nextRole = request.data.role;

      if (userId.equals(adminId.data) && nextRole !== "admin") {
        throw new HttpError(409, "Admins cannot remove their own admin role");
      }
      if (nextRole === "seller" && currentUser.role !== "seller") {
        throw new HttpError(
          409,
          "Seller role can only be granted through seller application approval",
        );
      }
      if (nextRole === currentUser.role) {
        return toAdminUserProfile(currentUser);
      }

      const updated = await repository.updateRoleIfCurrent(
        userId,
        currentUser.role,
        nextRole,
      );
      if (!updated) {
        throw new HttpError(409, "User role changed before update");
      }

      return toAdminUserProfile(await findUser(userId));
    },
  };
}

type UserManagementServiceInstance = ReturnType<
  typeof createUserManagementService
>;

let userManagementServicePromise:
  | Promise<UserManagementServiceInstance>
  | undefined;

async function initializeUserManagementService(): Promise<UserManagementServiceInstance> {
  return createUserManagementService(await getUserManagementRepository());
}

export function getUserManagementService(): Promise<UserManagementServiceInstance> {
  if (!userManagementServicePromise) {
    userManagementServicePromise = initializeUserManagementService().catch(
      (error: unknown) => {
        userManagementServicePromise = undefined;
        throw error;
      },
    );
  }
  return userManagementServicePromise;
}
