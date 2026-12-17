import {
  MongoServerError,
  ObjectId,
  type Db,
  type MongoClient,
} from "mongodb";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import { mongoObjectIdSchema } from "../shared/validation.js";
import { HttpError } from "../../utils/http-error.js";
import type { Listing } from "../listing/listing.model.js";
import {
  createListingRepository,
  type ListingRepository,
} from "../listing/listing.repository.js";
import type {
  Order,
  OrderRecord,
  OrderStatus,
} from "./order.model.js";
import { canTransitionOrderStatus } from "./order.model.js";
import {
  createOrderRepository,
  type OrderPage,
  type OrderRepository,
} from "./order.repository.js";
import {
  orderCreateSchema,
  orderListQuerySchema,
  orderTransitionInputSchema,
} from "./order.validation.js";

type OrderListingRepository = Pick<
  ListingRepository,
  | "findById"
  | "reserveForOrder"
  | "releaseOrderReservation"
  | "sellReservedListing"
>;

export interface OrderTransactionRepositories {
  orders: OrderRepository;
  listings: OrderListingRepository;
}

export type OrderTransactionRunner = <Result extends object>(
  operation: (transaction: OrderTransactionRepositories) => Promise<Result>,
) => Promise<Result>;

export interface OrderService {
  create(input: unknown, buyer: AuthSession | null | undefined): Promise<OrderRecord>;
  listMine(input: unknown, buyer: AuthSession | null | undefined): Promise<OrderPage>;
  getById(
    id: unknown,
    participant: AuthSession | null | undefined,
  ): Promise<OrderRecord>;
  listSeller(
    input: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<OrderPage>;
  confirm(
    id: unknown,
    input: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<OrderRecord>;
  reject(
    id: unknown,
    input: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<OrderRecord>;
  cancel(
    id: unknown,
    input: unknown,
    buyer: AuthSession | null | undefined,
  ): Promise<OrderRecord>;
  deliver(
    id: unknown,
    input: unknown,
    seller: AuthSession | null | undefined,
  ): Promise<OrderRecord>;
}

function assertRole(
  session: AuthSession | null | undefined,
  role: "buyer" | "seller",
): asserts session is AuthSession {
  if (!session || !session.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }

  if (!isUserRole(session.user.role) || session.user.role !== role) {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function assertOrderParticipant(
  session: AuthSession | null | undefined,
): asserts session is AuthSession {
  if (!session || !session.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }

  if (
    !isUserRole(session.user.role) ||
    (session.user.role !== "buyer" && session.user.role !== "seller")
  ) {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function parseOrderId(id: unknown): ObjectId {
  const parsed = mongoObjectIdSchema.safeParse(id);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid order ID");
  }
  return parsed.data;
}

function parseOrderList(input: unknown) {
  const parsed = orderListQuerySchema.safeParse(input);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid order query");
  }
  return parsed.data;
}

function validateTransitionInput(input: unknown): void {
  if (!orderTransitionInputSchema.safeParse(input).success) {
    throw new HttpError(400, "Invalid order transition input");
  }
}

function isDuplicatePendingOrder(error: unknown): boolean {
  if (
    !(error instanceof MongoServerError) ||
    error.code !== 11000 ||
    error.keyPattern === undefined
  ) {
    return false;
  }

  const keys = Object.keys(error.keyPattern);
  return keys.length === 1 && keys[0] === "listingId";
}

function isTransactionConflict(error: unknown): boolean {
  return (
    error instanceof MongoServerError &&
    (error.code === 112 || error.hasErrorLabel("TransientTransactionError"))
  );
}

export function createOrderService(
  orders: OrderRepository,
  listings: ListingRepository,
  runTransaction: OrderTransactionRunner,
): OrderService {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (!indexInitialization) {
      indexInitialization = Promise.all([
        orders.ensureIndexes(),
        listings.ensureIndexes(),
      ])
        .then(() => undefined)
        .catch((error: unknown) => {
          indexInitialization = undefined;
          throw error;
        });
    }

    return indexInitialization;
  }

  async function withTransaction<T extends object>(
    operation: (transaction: OrderTransactionRepositories) => Promise<T>,
  ): Promise<T> {
    try {
      return await runTransaction(operation);
    } catch (error) {
      if (isDuplicatePendingOrder(error) || isTransactionConflict(error)) {
        throw new HttpError(409, "Order could not be completed due to a conflict");
      }
      throw error;
    }
  }

  async function getOwnedOrder(
    transaction: OrderTransactionRepositories,
    id: ObjectId,
    ownerField: "buyerId" | "sellerId",
    ownerId: string,
    nextStatus: OrderStatus,
  ): Promise<OrderRecord> {
    const order = await transaction.orders.findById(id);
    if (!order || order[ownerField] !== ownerId) {
      throw new HttpError(404, "Order not found");
    }

    if (!canTransitionOrderStatus(order.status, nextStatus)) {
      throw new HttpError(409, "Order cannot be changed from its current status");
    }

    return order;
  }

  async function requireTransitionResult(
    transaction: OrderTransactionRepositories,
    id: ObjectId,
    transitioned: boolean,
  ): Promise<OrderRecord> {
    if (!transitioned) {
      throw new HttpError(409, "Order changed before the request completed");
    }
    const order = await transaction.orders.findById(id);
    if (!order) {
      throw new HttpError(500, "Order update could not be completed");
    }
    return order;
  }

  return {
    async create(input, buyer) {
      assertRole(buyer, "buyer");
      const request = orderCreateSchema.safeParse(input);
      if (!request.success) {
        throw new HttpError(400, "Invalid order input");
      }

      await ensureIndexesInitialized();

      return withTransaction(async (transaction) => {
        const listing = await transaction.listings.findById(
          request.data.listingId,
        );
        if (!listing) {
          throw new HttpError(404, "Listing not found");
        }
        if (listing.sellerId === buyer.user.id) {
          throw new HttpError(403, "You cannot order your own listing");
        }
        if (
          listing.status !== "active" ||
          listing.orderReservationId !== undefined
        ) {
          throw new HttpError(409, "Listing is not available");
        }

        const orderId = new ObjectId();
        const reserved = await transaction.listings.reserveForOrder(
          listing._id,
          orderId,
        );
        if (!reserved) {
          throw new HttpError(409, "Listing is no longer available");
        }

        await transaction.orders.create(orderId, {
          buyerId: buyer.user.id,
          sellerId: listing.sellerId,
          listingId: listing._id,
          listingSnapshot: {
            title: listing.title,
            price: listing.price,
            ...(listing.images[0] ? { image: listing.images[0] } : {}),
          },
          quantity: 1,
          totalAmount: listing.price,
        });

        const order = await transaction.orders.findById(orderId);
        if (!order) {
          throw new HttpError(500, "Order could not be created");
        }
        return order;
      });
    },

    async listMine(input, buyer) {
      assertRole(buyer, "buyer");
      const query = parseOrderList(input);
      await ensureIndexesInitialized();
      return orders.listByBuyer(buyer.user.id, query);
    },

    async getById(id, participant) {
      assertOrderParticipant(participant);
      const orderId = parseOrderId(id);
      await ensureIndexesInitialized();
      const order = await orders.findByParticipant(
        orderId,
        participant.user.id,
      );
      if (!order) {
        throw new HttpError(404, "Order not found");
      }
      return order;
    },

    async listSeller(input, seller) {
      assertRole(seller, "seller");
      const query = parseOrderList(input);
      await ensureIndexesInitialized();
      return orders.listBySeller(seller.user.id, query);
    },

    async confirm(id, input, seller) {
      assertRole(seller, "seller");
      const orderId = parseOrderId(id);
      validateTransitionInput(input);
      await ensureIndexesInitialized();

      return withTransaction(async (transaction) => {
        const order = await getOwnedOrder(
          transaction,
          orderId,
          "sellerId",
          seller.user.id,
          "confirmed",
        );
        const listingUpdated = await transaction.listings.sellReservedListing(
          order.listingId,
          order._id,
        );
        if (!listingUpdated) {
          throw new HttpError(409, "Listing reservation is no longer valid");
        }
        return requireTransitionResult(
          transaction,
          orderId,
          await transaction.orders.confirmPendingBySeller(
            orderId,
            seller.user.id,
          ),
        );
      });
    },

    async reject(id, input, seller) {
      assertRole(seller, "seller");
      const orderId = parseOrderId(id);
      validateTransitionInput(input);
      await ensureIndexesInitialized();

      return withTransaction(async (transaction) => {
        const order = await getOwnedOrder(
          transaction,
          orderId,
          "sellerId",
          seller.user.id,
          "rejected",
        );
        const listingReleased =
          await transaction.listings.releaseOrderReservation(
            order.listingId,
            order._id,
          );
        if (!listingReleased) {
          throw new HttpError(409, "Listing reservation is no longer valid");
        }
        return requireTransitionResult(
          transaction,
          orderId,
          await transaction.orders.rejectPendingBySeller(
            orderId,
            seller.user.id,
          ),
        );
      });
    },

    async cancel(id, input, buyer) {
      assertRole(buyer, "buyer");
      const orderId = parseOrderId(id);
      validateTransitionInput(input);
      await ensureIndexesInitialized();

      return withTransaction(async (transaction) => {
        const order = await getOwnedOrder(
          transaction,
          orderId,
          "buyerId",
          buyer.user.id,
          "cancelled",
        );
        const listingReleased =
          await transaction.listings.releaseOrderReservation(
            order.listingId,
            order._id,
          );
        if (!listingReleased) {
          throw new HttpError(409, "Listing reservation is no longer valid");
        }
        return requireTransitionResult(
          transaction,
          orderId,
          await transaction.orders.cancelPendingByBuyer(
            orderId,
            buyer.user.id,
          ),
        );
      });
    },

    async deliver(id, input, seller) {
      assertRole(seller, "seller");
      const orderId = parseOrderId(id);
      validateTransitionInput(input);
      await ensureIndexesInitialized();

      return withTransaction(async (transaction) => {
        await getOwnedOrder(
          transaction,
          orderId,
          "sellerId",
          seller.user.id,
          "delivered",
        );
        return requireTransitionResult(
          transaction,
          orderId,
          await transaction.orders.deliverConfirmedBySeller(
            orderId,
            seller.user.id,
          ),
        );
      });
    },
  };
}

export function createMongoOrderTransactionRunner(
  client: MongoClient,
  database: Db,
): OrderTransactionRunner {
  const orderCollection = database.collection<Order>("orders");
  const listingCollection = database.collection<Listing>("listings");

  return async <Result extends object>(
    operation: (
      transaction: OrderTransactionRepositories,
    ) => Promise<Result>,
  ): Promise<Result> => {
    const session = client.startSession();

    try {
      const result = await session.withTransaction(async () =>
        operation({
          orders: createOrderRepository(orderCollection, session),
          listings: createListingRepository(listingCollection, session),
        }),
      );
      if (result === undefined) {
        throw new Error("MongoDB transaction completed without a result.");
      }
      return result;
    } finally {
      await session.endSession();
    }
  };
}

type OrderServiceInstance = ReturnType<typeof createOrderService>;

let orderServicePromise: Promise<OrderServiceInstance> | undefined;

async function initializeOrderService(): Promise<OrderServiceInstance> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createOrderService(
    createOrderRepository(database.collection<Order>("orders")),
    createListingRepository(database.collection<Listing>("listings")),
    createMongoOrderTransactionRunner(database.client, database),
  );
}

export function getOrderService(): Promise<OrderServiceInstance> {
  if (!orderServicePromise) {
    orderServicePromise = initializeOrderService().catch((error: unknown) => {
      orderServicePromise = undefined;
      throw error;
    });
  }
  return orderServicePromise;
}
