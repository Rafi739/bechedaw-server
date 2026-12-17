import { z } from "zod";
import { mongoObjectIdSchema } from "../shared/validation.js";

const contactField = (maximum: number) =>
  z.string().trim().min(2).max(maximum);

export const paymentInitializationSchema = z.strictObject({
  orderId: mongoObjectIdSchema,
  phone: z
    .string()
    .trim()
    .min(7)
    .max(20)
    .regex(/^[+0-9()\-\s]+$/),
  address: contactField(50),
  address2: contactField(50).optional(),
  city: contactField(50),
  postcode: z.string().trim().min(2).max(30),
  country: contactField(50),
});

export type PaymentInitializationInput = z.output<
  typeof paymentInitializationSchema
>;
