import { z } from "zod";
import { mongoObjectIdSchema } from "../shared/validation.js";
import { ORDER_STATUSES } from "./order.model.js";

const queryIntegerSchema = (maximum: number, defaultValue: number) =>
  z.preprocess(
    (value: unknown) =>
      typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : value,
    z.number().int().min(1).max(maximum).default(defaultValue),
  );

export const orderCreateSchema = z.strictObject({
  listingId: mongoObjectIdSchema,
});

export const orderListQuerySchema = z.strictObject({
  page: queryIntegerSchema(1_000_000, 1),
  pageSize: queryIntegerSchema(100, 20),
  status: z.enum(ORDER_STATUSES).optional(),
});

export const orderTransitionInputSchema = z.preprocess(
  (value: unknown) => (value === undefined ? {} : value),
  z.strictObject({}),
);

export type OrderCreateInput = z.output<typeof orderCreateSchema>;
export type OrderListQueryInput = z.output<typeof orderListQuerySchema>;
