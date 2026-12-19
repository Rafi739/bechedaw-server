import { z } from "zod";
import {
  httpUrlSchema,
  mongoObjectIdSchema,
  slugSchema,
} from "../shared/validation.js";
import { LISTING_STATUSES, PRODUCT_CONDITIONS } from "./listing.model.js";

const titleSchema = z
  .string()
  .trim()
  .min(1, "title must not be empty")
  .max(200, "title must be at most 200 characters");
const descriptionSchema = z
  .string()
  .trim()
  .min(1, "description must not be empty")
  .max(10_000, "description must be at most 10000 characters");
const priceSchema = z
  .number()
  .finite()
  .positive("price must be greater than zero");
const imagesSchema = z
  .array(httpUrlSchema)
  .min(1, "at least one product image is required")
  .max(12, "at most 12 product images are allowed");
const locationSchema = z
  .string()
  .trim()
  .min(1, "location must not be empty")
  .max(160, "location must be at most 160 characters");
const conditionSchema = z.enum(PRODUCT_CONDITIONS);
const statusSchema = z.enum(LISTING_STATUSES);
const sellerIdSchema = z
  .string()
  .trim()
  .min(1, "sellerId must not be empty")
  .max(128, "sellerId must be at most 128 characters");

export const listingSellerIdSchema = sellerIdSchema;

const listingFieldsSchema = z.strictObject({
  title: titleSchema,
  slug: slugSchema,
  description: descriptionSchema,
  categoryId: mongoObjectIdSchema,
  price: priceSchema,
  condition: conditionSchema,
  images: imagesSchema,
  location: locationSchema,
});

const listingUpdateFieldsSchema = listingFieldsSchema.partial();

export const listingCreateSchema = listingFieldsSchema.extend({
  status: statusSchema.default("draft"),
});

export const listingSellerCreateSchema = listingFieldsSchema;

export const listingRepositoryCreateSchema = listingCreateSchema.extend({
  sellerId: sellerIdSchema,
});

function hasListingChanges(listing: Record<string, unknown>): boolean {
  return Object.values(listing).some((value) => value !== undefined);
}

export const listingSellerUpdateSchema = listingUpdateFieldsSchema.refine(
  hasListingChanges,
  "at least one listing field must be provided",
);

export const listingUpdateSchema = listingUpdateFieldsSchema
  .extend({
    status: statusSchema.optional(),
  })
  .refine(
    hasListingChanges,
    "at least one listing field must be provided",
  );

const queryIntegerSchema = (maximum: number, defaultValue: number) =>
  z.preprocess(
    (value: unknown) =>
      typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : value,
    z.number().int().min(1).max(maximum).default(defaultValue),
  );

export const LISTING_SORT_ORDERS = [
  "newest",
  "price-asc",
  "price-desc",
] as const;

export const listingListQuerySchema = z.strictObject({
  page: queryIntegerSchema(1_000_000, 1),
  pageSize: queryIntegerSchema(100, 20),
  search: z
    .string()
    .trim()
    .min(1, "search must not be empty")
    .max(100, "search must be at most 100 characters")
    .optional(),
  categoryId: mongoObjectIdSchema.optional(),
  condition: conditionSchema.optional(),
  sort: z.enum(LISTING_SORT_ORDERS).default("newest"),
});

export const listingSellerListQuerySchema =
  listingListQuerySchema.extend({
    status: statusSchema.optional(),
  });

export const listingModerationQueueQuerySchema =
  listingListQuerySchema.pick({
    page: true,
    pageSize: true,
  });

export const listingApprovalInputSchema = z.preprocess(
  (value: unknown) => (value === undefined ? {} : value),
  z.strictObject({}),
);

export const listingRejectionInputSchema = z.strictObject({
  rejectionReason: z
    .string()
    .trim()
    .min(20, "rejectionReason must contain at least 20 characters")
    .max(1000, "rejectionReason must be at most 1000 characters"),
});

export type ListingCreateInput = z.output<typeof listingCreateSchema>;
export type ListingSellerCreateInput = z.output<
  typeof listingSellerCreateSchema
>;
export type ListingRepositoryCreateInput = z.output<
  typeof listingRepositoryCreateSchema
>;
export type ListingUpdateInput = z.output<typeof listingUpdateSchema>;
export type ListingSellerUpdateInput = z.output<
  typeof listingSellerUpdateSchema
>;
export type ListingSortOrder = (typeof LISTING_SORT_ORDERS)[number];
export type ListingListQueryInput = z.output<typeof listingListQuerySchema>;
export type ListingSellerListQueryInput = z.output<
  typeof listingSellerListQuerySchema
>;
export type ListingModerationQueueQueryInput = z.output<
  typeof listingModerationQueueQuerySchema
>;
export type ListingRejectionInput = z.output<
  typeof listingRejectionInputSchema
>;
