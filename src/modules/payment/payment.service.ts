import { randomBytes } from "node:crypto";
import {
  MongoServerError,
  ObjectId,
  type Db,
  type MongoClient,
} from "mongodb";
import { z } from "zod";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import { isUserRole } from "../auth/roles.js";
import type { Order, OrderRecord } from "../order/order.model.js";
import {
  createOrderRepository,
  type OrderRepository,
} from "../order/order.repository.js";
import type {
  Payment,
  PaymentRecord,
  PaymentStatus,
} from "./payment.model.js";
import {
  createPaymentRepository,
  type PaymentRepository,
} from "./payment.repository.js";
import type { PaymentProvider } from "./payment.provider.js";
import { PAYMENT_CURRENCY } from "./payment.provider.js";
import { paymentInitializationSchema } from "./payment.validation.js";

type PaymentOrderRepository = Pick<
  OrderRepository,
  "findById" | "markPaymentPaid" | "markPaymentReview" | "ensureIndexes"
>;

export interface PaymentTransactionRepositories {
  orders: Pick<
    OrderRepository,
    "findById" | "markPaymentPaid" | "markPaymentReview"
  >;
  payments: PaymentRepository;
}

export type PaymentTransactionRunner = <Result extends object>(
  operation: (transaction: PaymentTransactionRepositories) => Promise<Result>,
) => Promise<Result>;

export type PaymentCallbackKind =
  | "success"
  | "failure"
  | "cancel"
  | "ipn";

export interface PaymentService {
  initialize(
    input: unknown,
    buyer: AuthSession | null | undefined,
  ): Promise<{
    paymentId: ObjectId;
    transactionId: string;
    redirectUrl: string;
  }>;
  handleCallback(
    kind: PaymentCallbackKind,
    input: unknown,
  ): Promise<{ status: PaymentStatus }>;
}

const customerIdentitySchema = z.strictObject({
  name: z.string().trim().min(2).max(50),
  email: z.string().trim().email().max(50),
});

function assertBuyer(
  session: AuthSession | null | undefined,
): asserts session is AuthSession {
  if (!session || !session.user.id.trim()) {
    throw new HttpError(401, "Authentication required");
  }
  if (!isUserRole(session.user.role) || session.user.role !== "buyer") {
    throw new HttpError(403, "Insufficient permissions");
  }
}

function toMinorUnits(amount: number): number | undefined {
  if (!Number.isFinite(amount) || amount <= 0) {
    return undefined;
  }
  const minorUnits = Math.round(amount * 100);
  if (
    !Number.isSafeInteger(minorUnits) ||
    Math.abs(amount - minorUnits / 100) > 0.0000001
  ) {
    return undefined;
  }
  return minorUnits;
}

function formatMinorUnits(amountMinorUnits: number): string {
  return `${Math.floor(amountMinorUnits / 100)}.${String(
    amountMinorUnits % 100,
  ).padStart(2, "0")}`;
}

function paymentAmountMinorUnits(payment: PaymentRecord): number | undefined {
  return toMinorUnits(payment.amount);
}

function orderMatchesPayment(order: OrderRecord, payment: PaymentRecord): boolean {
  return (
    order.buyerId === payment.buyerId &&
    toMinorUnits(order.totalAmount) === paymentAmountMinorUnits(payment)
  );
}

function isDuplicatePayment(error: unknown): boolean {
  if (!(error instanceof MongoServerError) || error.code !== 11000) {
    return false;
  }
  const keys =
    error.keyPattern && typeof error.keyPattern === "object"
      ? Object.keys(error.keyPattern)
      : [];
  return (
    (keys.length === 1 && keys[0] === "orderId") ||
    (keys.length === 1 && keys[0] === "transactionId")
  );
}

function isTransactionConflict(error: unknown): boolean {
  return (
    error instanceof MongoServerError &&
    (error.code === 112 || error.hasErrorLabel("TransientTransactionError"))
  );
}

function assertCallbackKind(
  kind: PaymentCallbackKind,
  status: VerifiedPaymentCallbackStatus,
): void {
  if (
    (kind === "success" && status !== "succeeded") ||
    (kind === "failure" && status !== "failed") ||
    (kind === "cancel" && status !== "cancelled")
  ) {
    throw new HttpError(400, "Payment callback status does not match its endpoint");
  }
}

type VerifiedPaymentCallbackStatus = "succeeded" | "failed" | "cancelled";

function makeTransactionId(): string {
  return randomBytes(15).toString("hex");
}

export function createPaymentService(
  orders: PaymentOrderRepository,
  payments: PaymentRepository,
  provider: PaymentProvider,
  runTransaction: PaymentTransactionRunner,
): PaymentService {
  let indexInitialization: Promise<void> | undefined;

  function ensureIndexesInitialized(): Promise<void> {
    if (!indexInitialization) {
      indexInitialization = Promise.all([
        orders.ensureIndexes(),
        payments.ensureIndexes(),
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
    operation: (transaction: PaymentTransactionRepositories) => Promise<T>,
  ): Promise<T> {
    try {
      return await runTransaction(operation);
    } catch (error) {
      if (isDuplicatePayment(error) || isTransactionConflict(error)) {
        throw new HttpError(409, "Payment could not be completed due to a conflict");
      }
      throw error;
    }
  }

  function assertPayableOrder(
    order: OrderRecord,
    buyerId: string,
    expectedOrderId: ObjectId,
  ): number {
    if (!order._id.equals(expectedOrderId) || order.buyerId !== buyerId) {
      throw new HttpError(404, "Order not found");
    }
    if (order.sellerId === buyerId) {
      throw new HttpError(403, "You cannot pay for your own listing");
    }
    if (
      order.status !== "pending" ||
      (order.paymentStatus !== undefined &&
        order.paymentStatus !== "unpaid")
    ) {
      throw new HttpError(409, "Order is not eligible for payment");
    }

    const amountMinorUnits = toMinorUnits(order.totalAmount);
    if (
      amountMinorUnits === undefined ||
      amountMinorUnits < 1_000 ||
      amountMinorUnits > 50_000_000
    ) {
      throw new HttpError(400, "Order amount is outside SSLCommerz limits");
    }
    return amountMinorUnits;
  }

  async function findCurrentPayment(
    transaction: PaymentTransactionRepositories,
    transactionId: string,
  ): Promise<PaymentRecord> {
    const payment = await transaction.payments.findByTransactionId(
      transactionId,
    );
    if (!payment) {
      throw new HttpError(404, "Payment not found");
    }
    return payment;
  }

  async function setPaymentStatus(
    transaction: PaymentTransactionRepositories,
    paymentId: ObjectId,
    currentStatuses: readonly PaymentStatus[],
    status: PaymentStatus,
    validationId: string | undefined,
  ): Promise<void> {
    const updated = await transaction.payments.setVerifiedStatus(
      paymentId,
      currentStatuses,
      status,
      validationId,
    );
    if (!updated) {
      throw new HttpError(409, "Payment changed before callback processing");
    }
  }

  return {
    async initialize(input, buyer) {
      assertBuyer(buyer);
      const request = paymentInitializationSchema.safeParse(input);
      if (!request.success) {
        throw new HttpError(400, "Invalid payment initialization input");
      }
      const customerIdentity = customerIdentitySchema.safeParse({
        name: buyer.user.name,
        email: buyer.user.email,
      });
      if (!customerIdentity.success) {
        throw new HttpError(400, "Buyer profile is not ready for payment");
      }

      await ensureIndexesInitialized();
      const order = await orders.findById(request.data.orderId);
      if (!order || order.buyerId !== buyer.user.id) {
        throw new HttpError(404, "Order not found");
      }
      const amountMinorUnits = assertPayableOrder(
        order,
        buyer.user.id,
        request.data.orderId,
      );
      const existingPayment = await payments.findPendingByOrder(
        order._id,
        buyer.user.id,
      );
      if (existingPayment) {
        const existingAmount = paymentAmountMinorUnits(existingPayment);
        if (
          existingAmount !== amountMinorUnits ||
          existingPayment.currency !== PAYMENT_CURRENCY
        ) {
          throw new HttpError(409, "Pending payment does not match the order");
        }
        if (!existingPayment.gatewayUrl) {
          throw new HttpError(409, "Payment initialization is already in progress");
        }
        return {
          paymentId: existingPayment._id,
          transactionId: existingPayment.transactionId,
          redirectUrl: existingPayment.gatewayUrl,
        };
      }

      const transactionId = makeTransactionId();
      const paymentId = new ObjectId();

      await withTransaction(async (transaction) => {
        const currentOrder = await transaction.orders.findById(order._id);
        if (!currentOrder) {
          throw new HttpError(404, "Order not found");
        }
        const currentAmount = assertPayableOrder(
          currentOrder,
          buyer.user.id,
          order._id,
        );
        if (currentAmount !== amountMinorUnits) {
          throw new HttpError(409, "Order amount changed during payment setup");
        }
        const pending = await transaction.payments.findPendingByOrder(
          order._id,
          buyer.user.id,
        );
        if (pending) {
          throw new HttpError(409, "A payment is already pending for this order");
        }
        await transaction.payments.create(paymentId, {
          orderId: order._id,
          buyerId: buyer.user.id,
          transactionId,
          provider: "sslcommerz",
          amount: amountMinorUnits / 100,
          currency: PAYMENT_CURRENCY,
        });
        return { paymentId };
      });

      let checkout: { redirectUrl: string };
      try {
        checkout = await provider.initiate({
          transactionId,
          amount: formatMinorUnits(amountMinorUnits),
          productName: order.listingSnapshot.title,
          customer: {
            ...customerIdentity.data,
            phone: request.data.phone,
            address: request.data.address,
            ...(request.data.address2 === undefined
              ? {}
              : { address2: request.data.address2 }),
            city: request.data.city,
            postcode: request.data.postcode,
            country: request.data.country,
          },
        });
      } catch (error) {
        await withTransaction(async (transaction) => {
          await transaction.payments.failInitialization(paymentId);
          return { paymentId };
        });
        throw error;
      }

      await withTransaction(async (transaction) => {
        const saved = await transaction.payments.setGatewayUrl(
          paymentId,
          checkout.redirectUrl,
        );
        if (!saved) {
          throw new HttpError(409, "Payment changed before checkout was ready");
        }
        return { paymentId };
      });

      return {
        paymentId,
        transactionId,
        redirectUrl: checkout.redirectUrl,
      };
    },

    async handleCallback(kind, input) {
      await ensureIndexesInitialized();
      const callback = await provider.verifyCallback(input);
      assertCallbackKind(kind, callback.status);
      const initialPayment = await payments.findByTransactionId(
        callback.transactionId,
      );
      if (!initialPayment) {
        throw new HttpError(404, "Payment not found");
      }
      if (
        paymentAmountMinorUnits(initialPayment) !== callback.amountMinorUnits ||
        initialPayment.currency !== callback.currency
      ) {
        throw new HttpError(400, "Payment callback does not match the payment");
      }

      return withTransaction(async (transaction) => {
        const payment = await findCurrentPayment(
          transaction,
          callback.transactionId,
        );
        if (
          paymentAmountMinorUnits(payment) !== callback.amountMinorUnits ||
          payment.currency !== callback.currency
        ) {
          throw new HttpError(400, "Payment callback does not match the payment");
        }

        if (callback.status !== "succeeded") {
          if (
            payment.status === "succeeded" ||
            payment.status === "requires_review" ||
            payment.status === callback.status
          ) {
            return { status: payment.status };
          }
          if (payment.status !== "pending") {
            return { status: payment.status };
          }
          const updated = await transaction.payments.setVerifiedStatus(
            payment._id,
            ["pending"],
            callback.status,
          );
          if (!updated) {
            throw new HttpError(409, "Payment changed before callback processing");
          }
          return { status: callback.status };
        }

        if (
          payment.status === "succeeded" ||
          payment.status === "requires_review"
        ) {
          await transaction.payments.cancelOtherPendingForOrder(
            payment.orderId,
            payment._id,
          );
          return { status: payment.status };
        }

        const order = await transaction.orders.findById(payment.orderId);
        if (!order || !orderMatchesPayment(order, payment)) {
          await setPaymentStatus(
            transaction,
            payment._id,
            ["pending", "failed", "cancelled"],
            "requires_review",
            callback.validationId,
          );
          await transaction.payments.cancelOtherPendingForOrder(
            payment.orderId,
            payment._id,
          );
          return { status: "requires_review" };
        }

        if (
          order.paymentStatus === "paid" &&
          order.paymentId?.equals(payment._id)
        ) {
          await setPaymentStatus(
            transaction,
            payment._id,
            ["pending", "failed", "cancelled"],
            "succeeded",
            callback.validationId,
          );
          await transaction.payments.cancelOtherPendingForOrder(
            payment.orderId,
            payment._id,
          );
          return { status: "succeeded" };
        }

        if (order.paymentStatus === "paid") {
          await setPaymentStatus(
            transaction,
            payment._id,
            ["pending", "failed", "cancelled"],
            "requires_review",
            callback.validationId,
          );
          await transaction.payments.cancelOtherPendingForOrder(
            payment.orderId,
            payment._id,
          );
          return { status: "requires_review" };
        }

        if (
          (order.status === "pending" || order.status === "confirmed") &&
          (order.paymentStatus === undefined ||
            order.paymentStatus === "unpaid")
        ) {
          const orderPaid = await transaction.orders.markPaymentPaid(
            order._id,
            payment.buyerId,
            payment._id,
          );
          if (orderPaid) {
            await setPaymentStatus(
              transaction,
              payment._id,
              ["pending", "failed", "cancelled"],
              "succeeded",
              callback.validationId,
            );
            await transaction.payments.cancelOtherPendingForOrder(
              payment.orderId,
              payment._id,
            );
            return { status: "succeeded" };
          }
        }

        const orderMarkedForReview =
          await transaction.orders.markPaymentReview(
          order._id,
          payment.buyerId,
          payment._id,
        );
        const finalStatus = orderMarkedForReview
          ? "succeeded"
          : "requires_review";
        await setPaymentStatus(
          transaction,
          payment._id,
          ["pending", "failed", "cancelled"],
          finalStatus,
          callback.validationId,
        );
        await transaction.payments.cancelOtherPendingForOrder(
          payment.orderId,
          payment._id,
        );
        return { status: finalStatus };
      });
    },
  };
}

export function createMongoPaymentTransactionRunner(
  client: MongoClient,
  database: Db,
): PaymentTransactionRunner {
  const orderCollection = database.collection<Order>("orders");
  const paymentCollection = database.collection<Payment>("payments");

  return async <Result extends object>(
    operation: (
      transaction: PaymentTransactionRepositories,
    ) => Promise<Result>,
  ): Promise<Result> => {
    const session = client.startSession();

    try {
      const result = await session.withTransaction(async () =>
        operation({
          orders: createOrderRepository(orderCollection, session),
          payments: createPaymentRepository(paymentCollection, session),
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

type PaymentServiceInstance = ReturnType<typeof createPaymentService>;

let paymentServicePromise: Promise<PaymentServiceInstance> | undefined;

async function initializePaymentService(): Promise<PaymentServiceInstance> {
  const { getDatabase } = await import("../../config/database.js");
  const { env } = await import("../../config/env.js");
  const { createSslCommerzProvider } = await import("./payment.provider.js");
  const database = await getDatabase();

  return createPaymentService(
    createOrderRepository(database.collection<Order>("orders")),
    createPaymentRepository(database.collection<Payment>("payments")),
    createSslCommerzProvider({
      storeId: env.SSLCOMMERZ_STORE_ID,
      storePassword: env.SSLCOMMERZ_STORE_PASSWORD,
      sandbox: env.SSLCOMMERZ_SANDBOX,
      callbackBaseUrl: env.SSLCOMMERZ_CALLBACK_BASE_URL,
    }),
    createMongoPaymentTransactionRunner(database.client, database),
  );
}

export function getPaymentService(): Promise<PaymentServiceInstance> {
  if (!paymentServicePromise) {
    paymentServicePromise = initializePaymentService().catch(
      (error: unknown) => {
        paymentServicePromise = undefined;
        throw error;
      },
    );
  }
  return paymentServicePromise;
}
