import { z } from "zod";

export const assistantRequestSchema = z.strictObject({
  message: z
    .string()
    .trim()
    .min(1, "message must not be empty")
    .max(1000, "message must be at most 1000 characters"),
});

export const assistantModelResponseSchema = z.strictObject({
  answer: z.string().trim().min(1).max(2000),
  recommendedListingIds: z
    .array(z.string().trim().min(1).max(64))
    .max(8),
});

export type AssistantRequest = z.output<typeof assistantRequestSchema>;
