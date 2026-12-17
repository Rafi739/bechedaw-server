import { MongoServerError, type ObjectId } from "mongodb";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import { mongoObjectIdSchema } from "../shared/validation.js";
import { HttpError } from "../../utils/http-error.js";
import { getCategoryRepository } from "./category.repository.js";
import {
  categoryCreateSchema,
  categoryListQuerySchema,
  categoryUpdateSchema,
} from "./category.validation.js";

type CategoryServiceRepository = Pick<
  Awaited<ReturnType<typeof getCategoryRepository>>,
  | "create"
  | "findById"
  | "updateById"
  | "deleteById"
  | "listActive"
  | "hasListings"
  | "ensureIndexes"
>;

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

function parseId(id: unknown): ObjectId {
  const parsed = mongoObjectIdSchema.safeParse(id);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid category ID");
  }

  return parsed.data;
}

function isDuplicateSlug(error: unknown): boolean {
  return (
    error instanceof MongoServerError &&
    error.code === 11000 &&
    error.keyPattern !== undefined &&
    Object.keys(error.keyPattern).length === 1 &&
    Object.keys(error.keyPattern)[0] === "slug"
  );
}

export function createCategoryService(repository: CategoryServiceRepository) {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (indexInitialization) {
      return indexInitialization;
    }

    const initialization = repository.ensureIndexes().catch((error: unknown) => {
      indexInitialization = undefined;
      throw error;
    });
    indexInitialization = initialization;
    return initialization;
  }

  async function mapDuplicateSlug<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (isDuplicateSlug(error)) {
        throw new HttpError(409, "A category with this slug already exists");
      }

      throw error;
    }
  }

  return {
    async listActive(input: unknown) {
      const query = categoryListQuerySchema.safeParse(input);
      if (!query.success) {
        throw new HttpError(400, "Invalid category query");
      }

      await ensureIndexesInitialized();
      return repository.listActive(query.data.limit);
    },

    async create(input: unknown, admin: AuthSession | null | undefined) {
      assertAdmin(admin);
      const category = categoryCreateSchema.safeParse(input);
      if (!category.success) {
        throw new HttpError(400, "Invalid category input");
      }

      await ensureIndexesInitialized();
      const id = await mapDuplicateSlug(() => repository.create(category.data));
      const created = await repository.findById(id);
      if (!created) {
        throw new HttpError(500, "Category could not be created");
      }

      return created;
    },

    async update(
      id: unknown,
      input: unknown,
      admin: AuthSession | null | undefined,
    ) {
      assertAdmin(admin);
      const categoryId = parseId(id);
      const patch = categoryUpdateSchema.safeParse(input);
      if (!patch.success) {
        throw new HttpError(400, "Invalid category input");
      }

      await ensureIndexesInitialized();
      const updated = await mapDuplicateSlug(() =>
        repository.updateById(categoryId, patch.data),
      );
      if (!updated) {
        throw new HttpError(404, "Category not found");
      }

      const category = await repository.findById(categoryId);
      if (!category) {
        throw new HttpError(404, "Category not found");
      }

      return category;
    },

    async delete(id: unknown, admin: AuthSession | null | undefined) {
      assertAdmin(admin);
      const categoryId = parseId(id);
      await ensureIndexesInitialized();

      if (await repository.hasListings(categoryId)) {
        throw new HttpError(409, "Category is referenced by existing listings");
      }

      if (!(await repository.deleteById(categoryId))) {
        throw new HttpError(404, "Category not found");
      }
    },
  };
}

export type CategoryService = ReturnType<typeof createCategoryService>;

export async function getCategoryService(): Promise<CategoryService> {
  return createCategoryService(await getCategoryRepository());
}
