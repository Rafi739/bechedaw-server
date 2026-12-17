import type { ObjectId, WithId } from "mongodb";

export const PRODUCT_CONDITIONS = [
  "new",
  "like-new",
  "good",
  "fair",
  "poor",
] as const;

export type ProductCondition = (typeof PRODUCT_CONDITIONS)[number];

export const LISTING_STATUSES = [
  "draft",
  "active",
  "rejected",
  "sold",
  "archived",
] as const;

export type ListingStatus = (typeof LISTING_STATUSES)[number];

export type Listing = {
  sellerId: string;
  title: string;
  slug: string;
  description: string;
  categoryId: ObjectId;
  orderReservationId?: ObjectId | undefined;
  price: number;
  condition: ProductCondition;
  images: string[];
  location: string;
  status: ListingStatus;
  averageRating?: number | undefined;
  reviewCount?: number | undefined;
  reviewedBy?: string | undefined;
  reviewedAt?: Date | undefined;
  rejectionReason?: string | undefined;
  createdAt: Date;
  updatedAt: Date;
};

export type ListingRecord = WithId<Listing>;
