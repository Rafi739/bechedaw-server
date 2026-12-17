import { ObjectId } from "mongodb";
import { z } from "zod";

export const mongoObjectIdSchema = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "must be a 24-character hexadecimal ObjectId")
  .transform((value) => new ObjectId(value));

export const httpUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname.length > 0 &&
      !url.username &&
      !url.password
    );
  }, "must be a valid HTTP(S) URL");

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "slug must not be empty")
  .max(160, "slug must be at most 160 characters")
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a lowercase hyphenated slug");
