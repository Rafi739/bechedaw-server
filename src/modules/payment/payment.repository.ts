import type {
  ClientSession,
  CreateIndexesOptions,
  Filter,
  IndexSpecification,
  ObjectId,
  OptionalUnlessRequiredId,
  UpdateFilter,
} from "mongodb";
import type { Payment, PaymentRecord, PaymentStatus } from "./payment.model.js";

export type PaymentCreateInput = Pick<
  Payment,
  | "orderId"
  | "buyerId"
  | "transactionId"
  | "provider"
  | "amount"
  | "currency"
  | "gatewayUrl"
>;

export interface PaymentCollectionPort {
  insertOne(
    document: OptionalUnlessRequiredId<Payment>,
    options?: { session?: ClientSession },
  ): Promise<{ insertedId: ObjectId }>;
  findOne(
    filter: Filter<Payment>,
    options?: { session?: ClientSession },
  ): Promise<PaymentRecord | null>;
  updateOne(
    filter: Filter<Payment>,
    update: UpdateFilter<Payment>,
    options?: { session?: ClientSession },
  ): Promise<{ matchedCount: number }>;
  updateMany(
    filter: Filter<Payment>,
    update: UpdateFilter<Payment>,
    options?: { session?: ClientSession },
  ): Promise<{ modifiedCount: number }>;
  createIndex(
    index: IndexSpecification,
    options?: CreateIndexesOptions,
  ): Promise<string>;
}

export interface PaymentRepository {
  create(id: ObjectId, input: PaymentCreateInput): Promise<void>;
  findByTransactionId(transactionId: string): Promise<PaymentRecord | null>;
  findPendingByOrder(
    orderId: ObjectId,
    buyerId: string,
  ): Promise<PaymentRecord | null>;
  setGatewayUrl(id: ObjectId, gatewayUrl: string): Promise<boolean>;
  failInitialization(id: ObjectId): Promise<boolean>;
  setVerifiedStatus(
    id: ObjectId,
    currentStatuses: readonly PaymentStatus[],
    status: PaymentStatus,
    validationId?: string,
  ): Promise<boolean>;
  cancelOtherPendingForOrder(
    orderId: ObjectId,
    exceptPaymentId: ObjectId,
  ): Promise<void>;
  ensureIndexes(): Promise<void>;
}

const paymentIndexes = [
  {
    index: { transactionId: 1 },
    options: { unique: true, name: "payments_transaction_id_unique" },
  },
  {
    index: { orderId: 1 },
    options: {
      unique: true,
      name: "payments_one_pending_per_order",
      partialFilterExpression: { status: "pending" },
    },
  },
  {
    index: { buyerId: 1, createdAt: -1, _id: -1 },
    options: { name: "payments_buyer_created" },
  },
] as const satisfies readonly {
  index: IndexSpecification;
  options: CreateIndexesOptions;
}[];

export function createPaymentRepository(
  collection: PaymentCollectionPort,
  session?: ClientSession,
): PaymentRepository {
  const sessionOptions = session ? { session } : undefined;

  return {
    async create(id, input): Promise<void> {
      const now = new Date();
      await collection.insertOne(
        {
          _id: id,
          ...input,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
        sessionOptions,
      );
    },

    async setGatewayUrl(id, gatewayUrl): Promise<boolean> {
      const result = await collection.updateOne(
        { _id: id, status: "pending" },
        { $set: { gatewayUrl, updatedAt: new Date() } },
        sessionOptions,
      );
      return result.matchedCount > 0;
    },

    async failInitialization(id): Promise<boolean> {
      const result = await collection.updateOne(
        { _id: id, status: "pending" },
        { $set: { status: "failed", updatedAt: new Date() } },
        sessionOptions,
      );
      return result.matchedCount > 0;
    },

    findByTransactionId(transactionId): Promise<PaymentRecord | null> {
      return collection.findOne({ transactionId }, sessionOptions);
    },

    findPendingByOrder(orderId, buyerId): Promise<PaymentRecord | null> {
      return collection.findOne(
        { orderId, buyerId, status: "pending" },
        sessionOptions,
      );
    },

    async setVerifiedStatus(
      id,
      currentStatuses,
      status,
      validationId,
    ): Promise<boolean> {
      const result = await collection.updateOne(
        { _id: id, status: { $in: [...currentStatuses] } },
        {
          $set: {
            status,
            verifiedAt: new Date(),
            updatedAt: new Date(),
            ...(validationId === undefined ? {} : { validationId }),
          },
        },
        sessionOptions,
      );
      return result.matchedCount > 0;
    },

    async cancelOtherPendingForOrder(orderId, exceptPaymentId): Promise<void> {
      await collection.updateMany(
        {
          orderId,
          _id: { $ne: exceptPaymentId },
          status: "pending",
        },
        {
          $set: { status: "cancelled", updatedAt: new Date() },
        },
        sessionOptions,
      );
    },

    async ensureIndexes(): Promise<void> {
      for (const { index, options } of paymentIndexes) {
        await collection.createIndex(index, options);
      }
    },
  };
}

export async function getPaymentRepository(): Promise<PaymentRepository> {
  const { getDatabase } = await import("../../config/database.js");
  const database = await getDatabase();

  return createPaymentRepository(database.collection<Payment>("payments"));
}
