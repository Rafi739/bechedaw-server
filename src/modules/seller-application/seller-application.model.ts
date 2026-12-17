import type { WithId } from "mongodb";

export const SELLER_APPLICATION_STATUSES = [
  "pending",
  "approved",
  "rejected",
] as const;

export type SellerApplicationStatus =
  (typeof SELLER_APPLICATION_STATUSES)[number];

export type SellerApplication = {
  userId: string;
  fullName: string;
  phone: string;
  address: string;
  reason: string;
  status: SellerApplicationStatus;
  reviewedBy?: string | undefined;
  reviewedAt?: Date | undefined;
  rejectionReason?: string | undefined;
  createdAt: Date;
  updatedAt: Date;
};

export type SellerApplicationRecord = WithId<SellerApplication>;
