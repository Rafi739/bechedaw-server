import { z } from "zod";
import { mongoObjectIdSchema } from "../shared/validation.js";

const queryIntegerSchema = (maximum: number, defaultValue: number) =>
  z.preprocess(
    (value: unknown) =>
      typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : value,
    z.number().int().min(1).max(maximum).default(defaultValue),
  );

export const reviewCreateSchema = z.strictObject({
  orderId: mongoObjectIdSchema,
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(1).max(2000),
});

export const reviewListQuerySchema = z.strictObject({
  page: queryIntegerSchema(1_000_000, 1),
  pageSize: queryIntegerSchema(100, 20),
});

export const reviewReviewerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100);

export const reviewListingIdSchema = mongoObjectIdSchema;

export type ReviewCreateInput = z.output<typeof reviewCreateSchema>;
export type ReviewListQueryInput = z.output<typeof reviewListQuerySchema>;
