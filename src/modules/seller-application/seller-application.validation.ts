import { z } from "zod";
import { mongoObjectIdSchema } from "../shared/validation.js";
import { SELLER_APPLICATION_STATUSES } from "./seller-application.model.js";

const userIdSchema = z
  .string()
  .trim()
  .min(1, "userId must not be empty")
  .max(128, "userId must be at most 128 characters");

const phoneSchema = z
  .string()
  .trim()
  .min(7, "phone must contain at least 7 characters")
  .max(24, "phone must be at most 24 characters")
  .regex(
    /^\+?[0-9][0-9\s().-]*$/,
    "phone must contain only digits and common phone separators",
  )
  .refine((value) => {
    const digitCount = value.replace(/\D/g, "").length;
    return digitCount >= 7 && digitCount <= 15;
  }, "phone must contain between 7 and 15 digits");

const sellerApplicationFieldsSchema = z.strictObject({
  fullName: z
    .string()
    .trim()
    .min(2, "fullName must contain at least 2 characters")
    .max(120, "fullName must be at most 120 characters"),
  phone: phoneSchema,
  address: z
    .string()
    .trim()
    .min(8, "address must contain at least 8 characters")
    .max(500, "address must be at most 500 characters"),
  reason: z
    .string()
    .trim()
    .min(20, "reason must contain at least 20 characters")
    .max(2000, "reason must be at most 2000 characters"),
});

export const sellerApplicationSubmissionSchema =
  sellerApplicationFieldsSchema;

export const sellerApplicationRepositoryCreateSchema =
  sellerApplicationSubmissionSchema.extend({
    userId: userIdSchema,
  });

const applicationIdSchema = z.strictObject({
  applicationId: mongoObjectIdSchema,
});

const rejectionReasonSchema = z
  .string()
  .trim()
  .min(20, "rejectionReason must contain at least 20 characters")
  .max(1000, "rejectionReason must be at most 1000 characters");

export const sellerApplicationApprovalSchema = applicationIdSchema;
export const sellerApplicationApprovalBodySchema = z.strictObject({});

export const sellerApplicationRejectionSchema = applicationIdSchema.extend({
  rejectionReason: rejectionReasonSchema,
});
export const sellerApplicationRejectionBodySchema = z.strictObject({
  rejectionReason: rejectionReasonSchema,
});

export const sellerApplicationListSchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(SELLER_APPLICATION_STATUSES).optional(),
});

export type SellerApplicationSubmissionInput = z.output<
  typeof sellerApplicationSubmissionSchema
>;
export type SellerApplicationRepositoryCreateInput = z.output<
  typeof sellerApplicationRepositoryCreateSchema
>;
export type SellerApplicationApprovalInput = z.output<
  typeof sellerApplicationApprovalSchema
>;
export type SellerApplicationRejectionInput = z.output<
  typeof sellerApplicationRejectionSchema
>;
export type SellerApplicationListInput = z.output<
  typeof sellerApplicationListSchema
>;
