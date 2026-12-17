import type { ObjectId, WithId } from "mongodb";

export type Review = {
  orderId: ObjectId;
  listingId: ObjectId;
  buyerId: string;
  sellerId: string;
  reviewerName: string;
  rating: number;
  comment: string;
  createdAt: Date;
  updatedAt: Date;
};

export type ReviewRecord = WithId<Review>;

export type PublicReview = Pick<
  ReviewRecord,
  "_id" | "rating" | "comment" | "reviewerName" | "createdAt"
>;
