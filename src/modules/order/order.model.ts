import type { ObjectId, WithId } from "mongodb";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "rejected",
  "cancelled",
  "delivered",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "requires_review",
] as const;

export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

export const ORDER_STATUS_TRANSITIONS = {
  pending: ["confirmed", "rejected", "cancelled"],
  confirmed: ["delivered"],
  rejected: [],
  cancelled: [],
  delivered: [],
} as const satisfies Record<OrderStatus, readonly OrderStatus[]>;

export function canTransitionOrderStatus(
  current: OrderStatus,
  next: OrderStatus,
): boolean {
  return ORDER_STATUS_TRANSITIONS[current].some((status) => status === next);
}

export type OrderListingSnapshot = {
  title: string;
  price: number;
  image?: string | undefined;
};

export type Order = {
  buyerId: string;
  sellerId: string;
  listingId: ObjectId;
  listingSnapshot: OrderListingSnapshot;
  quantity: 1;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus?: OrderPaymentStatus | undefined;
  paymentId?: ObjectId | undefined;
  createdAt: Date;
  updatedAt: Date;
};

export type OrderRecord = WithId<Order>;
