import { z } from "zod";
import { USER_ROLES } from "../auth/roles.js";
import { mongoObjectIdSchema } from "../shared/validation.js";

const queryIntegerSchema = (maximum: number, defaultValue: number) =>
  z.preprocess(
    (value: unknown) =>
      typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : value,
    z.number().int().min(1).max(maximum).default(defaultValue),
  );

export const userManagementListQuerySchema = z.strictObject({
  page: queryIntegerSchema(1_000_000, 1),
  limit: queryIntegerSchema(100, 20),
  search: z
    .string()
    .trim()
    .min(1, "search must not be empty")
    .max(100, "search must be at most 100 characters")
    .optional(),
  role: z.enum(USER_ROLES).optional(),
});

export const userManagementIdSchema = mongoObjectIdSchema;

export const userManagementRoleUpdateSchema = z.strictObject({
  role: z.enum(USER_ROLES),
});

export type UserManagementListQuery = z.output<
  typeof userManagementListQuerySchema
>;
export type UserManagementRoleUpdate = z.output<
  typeof userManagementRoleUpdateSchema
>;
