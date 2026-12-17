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

export const listingCreateSchema = listingFieldsSchema.extend({
  status: statusSchema.default("draft"),
});

export const listingRepositoryCreateSchema = listingCreateSchema.extend({
  sellerId: sellerIdSchema,
});

export const listingUpdateSchema = z
  .strictObject({
    title: titleSchema.optional(),
    slug: slugSchema.optional(),
    description: descriptionSchema.optional(),
    categoryId: mongoObjectIdSchema.optional(),
    price: priceSchema.optional(),
    condition: conditionSchema.optional(),
    images: imagesSchema.optional(),
    location: locationSchema.optional(),
    status: statusSchema.optional(),
  })
  .refine(
    (listing) => Object.values(listing).some((value) => value !== undefined),
    "at least one listing field must be provided",
  );

export type ListingCreateInput = z.output<typeof listingCreateSchema>;
export type ListingRepositoryCreateInput = z.output<
  typeof listingRepositoryCreateSchema
>;
export type ListingUpdateInput = z.output<typeof listingUpdateSchema>;
