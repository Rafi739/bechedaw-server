import { z } from "zod";
import { httpUrlSchema, slugSchema } from "../shared/validation.js";

const categoryFieldsSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, "name must not be empty")
    .max(120, "name must be at most 120 characters"),
  slug: slugSchema,
  description: z.string().trim().max(2000).optional(),
  imageUrl: httpUrlSchema.optional(),
});

export const categoryCreateSchema = categoryFieldsSchema.extend({
  isActive: z.boolean().default(true),
});

export const categoryUpdateSchema = categoryFieldsSchema
  .partial()
  .extend({
    isActive: z.boolean().optional(),
  })
  .refine(
    (category) => Object.values(category).some((value) => value !== undefined),
    "at least one category field must be provided",
  );

export const categoryListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CategoryCreateInput = z.output<typeof categoryCreateSchema>;
export type CategoryUpdateInput = z.output<typeof categoryUpdateSchema>;
export type CategoryListQueryInput = z.output<typeof categoryListQuerySchema>;
