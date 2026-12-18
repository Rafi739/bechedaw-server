import type {
  ClientSession,
  CreateIndexesOptions,
  Filter,
  FindOptions,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import type { Order, OrderRecord, OrderStatus } from "./order.model.js";
import type { OrderListQueryInput } from "./order.validation.js";

export type OrderCreateDocumentInput = {
  buyerId: string;
  sellerId: string;
  listingId: ObjectId;
  listingSnapshot: Order["listingSnapshot"];
  quantity: 1;
  totalAmount: number;
};

export interface OrderCursor {
  toArray(): Promise<OrderRecord[]>;
}

export interface OrderCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<Order>,
    options?: { session?: ClientSession },
  ): Promise<{ insertedId: ObjectId }>;
  findOne(
    filter: Filter<Order>,
    options?: { session?: ClientSession },
  ): Promise<OrderRecord | null>;
  find(filter: Filter<Order>, options?: FindOptions): OrderCursor;
  countDocuments(
    filter: Filter<Order>,
    options?: { session?: ClientSession },
  ): Promise<number>;
  updateOne(
    filter: Filter<Order>,
    update: UpdateFilter<Order>,
    options?: { session?: ClientSession },
  ): Promise<{ matchedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface OrderPage {
  items: OrderRecord[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface OrderRepository {
  create(
    id: ObjectId,
    input: OrderCreateDocumentInput,
  ): Promise<void>;
  findById(id: ObjectId): Promise<OrderRecord | null>;
  hasHistoryForListing(listingId: ObjectId): Promise<boolean>;
  findByParticipant(
    id: ObjectId,
    participantId: string,
  ): Promise<OrderRecord | null>;
  listByBuyer(
    buyerId: string,
    input: OrderListQueryInput,
  ): Promise<OrderPage>;
  listBySeller(
    sellerId: string,
    input: OrderListQueryInput,
  ): Promise<OrderPage>;
  cancelPendingByBuyer(id: ObjectId, buyerId: string): Promise<boolean>;
  confirmPendingBySeller(id: ObjectId, sellerId: string): Promise<boolean>;
  rejectPendingBySeller(id: ObjectId, sellerId: string): Promise<boolean>;
  deliverConfirmedBySeller(id: ObjectId, sellerId: string): Promise<boolean>;
  markPaymentPaid(
    id: ObjectId,
    buyerId: string,
    paymentId: ObjectId,
  ): Promise<boolean>;
  markPaymentReview(
    id: ObjectId,
    buyerId: string,
    paymentId: ObjectId,
  ): Promise<boolean>;
  ensureIndexes(): Promise<void>;
}

const orderIndexes = [
  {
    index: { buyerId: 1, createdAt: -1, _id: -1 },
    options: { name: "orders_buyer_created" },
  },
  {
    index: { sellerId: 1, createdAt: -1, _id: -1 },
    options: { name: "orders_seller_created" },
  },
  {
    index: { listingId: 1 },
    options: {
      unique: true,
      name: "orders_one_pending_per_listing",
      partialFilterExpression: { status: "pending" },
    },
  },
  {
    index: { listingId: 1, status: 1 },
    options: { name: "orders_listing_status" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

function orderPage(
  items: OrderRecord[],
  page: number,
  pageSize: number,
  totalItems: number,
): OrderPage {
  return {
    items,
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize),
  };
}

function statusFilter(status: OrderStatus | undefined): Filter<Order> {
  return status === undefined ? {} : { status };
}

const unpaidOrderFilter: Filter<Order> = {
  $or: [
    { paymentStatus: "unpaid" },
    { paymentStatus: { $exists: false } },
  ],
};

export function createOrderRepository(
  collection: OrderCollectionPort,
  session?: ClientSession,
): OrderRepository {
  const sessionOptions = session ? { session } : undefined;

  async function list(
    ownerFilter: Filter<Order>,
    input: OrderListQueryInput,
  ): Promise<OrderPage> {
    const filter: Filter<Order> = {
      ...ownerFilter,
      ...statusFilter(input.status),
    };
    const skip = (input.page - 1) * input.pageSize;
    const [items, totalItems] = await Promise.all([
      collection
        .find(filter, {
          sort: { createdAt: -1, _id: -1 },
          skip,
          limit: input.pageSize,
          ...sessionOptions,
        })
        .toArray(),
      collection.countDocuments(filter, sessionOptions),
    ]);

    return orderPage(items, input.page, input.pageSize, totalItems);
  }

  async function transition(
    filter: Filter<Order>,
    status: OrderStatus,
  ): Promise<boolean> {
    const result = await collection.updateOne(
      filter,
      { $set: { status, updatedAt: new Date() } },
      sessionOptions,
    );
    return result.matchedCount > 0;
  }

  return {
    async create(id, input): Promise<void> {
      const now = new Date();
      await collection.insertOne(
        {
          _id: id,
          ...input,
          status: "pending",
          paymentStatus: "unpaid",
          createdAt: now,
          updatedAt: now,
        },
        sessionOptions,
      );
    },

    findById(id): Promise<OrderRecord | null> {
      return collection.findOne({ _id: id }, sessionOptions);
    },

    async hasHistoryForListing(listingId): Promise<boolean> {
      return (
        (await collection.findOne({ listingId }, sessionOptions)) !== null
      );
    },

    findByParticipant(id, participantId): Promise<OrderRecord | null> {
      return collection.findOne(
        {
          _id: id,
          $or: [{ buyerId: participantId }, { sellerId: participantId }],
        },
        sessionOptions,
      );
    },

    listByBuyer(buyerId, input): Promise<OrderPage> {
      return list({ buyerId }, input);
    },

    listBySeller(sellerId, input): Promise<OrderPage> {
      return list({ sellerId }, input);
    },

    cancelPendingByBuyer(id, buyerId): Promise<boolean> {
      return transition(
        { _id: id, buyerId, status: "pending", ...unpaidOrderFilter },
        "cancelled",
      );
    },

    confirmPendingBySeller(id, sellerId): Promise<boolean> {
      return transition(
        {
          _id: id,
          sellerId,
          status: "pending",
          paymentStatus: { $ne: "requires_review" },
        },
        "confirmed",
      );
    },

    rejectPendingBySeller(id, sellerId): Promise<boolean> {
      return transition(
        { _id: id, sellerId, status: "pending", ...unpaidOrderFilter },
        "rejected",
      );
    },

    deliverConfirmedBySeller(id, sellerId): Promise<boolean> {
      return transition(
        {
          _id: id,
          sellerId,
          status: "confirmed",
          paymentStatus: { $ne: "requires_review" },
        },
        "delivered",
      );
    },

    async markPaymentPaid(id, buyerId, paymentId): Promise<boolean> {
      const result = await collection.updateOne(
        {
          _id: id,
          buyerId,
          status: { $in: ["pending", "confirmed"] },
          ...unpaidOrderFilter,
        },
        {
          $set: {
            paymentStatus: "paid",
            paymentId,
            updatedAt: new Date(),
          },
        },
        sessionOptions,
      );
      return result.matchedCount > 0;
    },

    async markPaymentReview(id, buyerId, paymentId): Promise<boolean> {
      const result = await collection.updateOne(
        {
          _id: id,
          buyerId,
          paymentStatus: { $ne: "paid" },
        },
        {
          $set: {
            paymentStatus: "requires_review",
            paymentId,
            updatedAt: new Date(),
          },
        },
        sessionOptions,
      );
      return result.matchedCount > 0;
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of orderIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getOrderRepository(): Promise<OrderRepository> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createOrderRepository(database.collection<Order>("orders"));
}
