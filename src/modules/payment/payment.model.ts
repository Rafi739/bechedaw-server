import type { ObjectId, WithId } from "mongodb";

export const PAYMENT_STATUSES = [
  "pending",
  "succeeded",
  "failed",
  "cancelled",
  "requires_review",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export type Payment = {
  orderId: ObjectId;
  buyerId: string;
  transactionId: string;
  provider: "sslcommerz";
  amount: number;
  currency: "BDT";
  status: PaymentStatus;
  gatewayUrl?: string | undefined;
  validationId?: string | undefined;
  verifiedAt?: Date | undefined;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentRecord = WithId<Payment>;
