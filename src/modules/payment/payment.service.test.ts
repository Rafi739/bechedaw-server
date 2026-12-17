import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { AuthSession } from "../auth/auth.types.js";
import type { OrderRecord } from "../order/order.model.js";
import type { OrderRepository } from "../order/order.repository.js";
import type { PaymentRecord, PaymentStatus } from "./payment.model.js";
import type { PaymentRepository } from "./payment.repository.js";
import {
  createPaymentService,
  type PaymentTransactionRepositories,
  type PaymentTransactionRunner,
} from "./payment.service.js";
import type {
  PaymentCheckoutRequest,
  PaymentProvider,
  VerifiedPaymentCallback,
} from "./payment.provider.js";

type MemoryState = {
  orders: OrderRecord[];
  payments: PaymentRecord[];
};

function makeSession(
  userId: string,
  role: AuthSession["user"]["role"],
): AuthSession {
  const now = new Date();
  return {
    session: {
      id: "verified-session",
      createdAt: now,
      updatedAt: now,
      userId,
      expiresAt: new Date(now.getTime() + 60_000),
      token: "verified-session-token",
    },
    user: {
      id: userId,
      createdAt: now,
      updatedAt: now,
      name: "Buyer Name",
      email: "buyer@example.test",
      emailVerified: true,
      role,
    },
  };
}

function makeOrder(
  overrides: Partial<OrderRecord> = {},
): OrderRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    buyerId: "buyer-1",
    sellerId: "seller-1",
    listingId: new ObjectId(),
    listingSnapshot: {
      title: "Used camera",
      price: 250,
    },
    quantity: 1,
    totalAmount: 250,
    status: "pending",
    paymentStatus: "unpaid",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeInitializationInput(orderId: ObjectId): Record<string, string> {
  return {
    orderId: orderId.toHexString(),
    phone: "+8801712345678",
    address: "12 Example Road",
    city: "Dhaka",
    postcode: "1207",
    country: "Bangladesh",
  };
}

function cloneState(state: MemoryState): MemoryState {
  return {
    orders: state.orders.map((order) => ({ ...order })),
    payments: state.payments.map((payment) => ({ ...payment })),
  };
}

function createHarness(
  initialOrder = makeOrder(),
  providerOverride?: PaymentProvider,
  failPaymentStatusUpdate = false,
  stateRef?: { current?: MemoryState },
) {
  const state: MemoryState = {
    orders: [initialOrder],
    payments: [],
  };
  if (stateRef) {
    stateRef.current = state;
  }
  let verifiedCallback: VerifiedPaymentCallback | undefined;
  const checkoutRequests: PaymentCheckoutRequest[] = [];
  let indexCalls = 0;

  function createRepositories(
    target: MemoryState,
  ): PaymentTransactionRepositories {
    const orders: PaymentTransactionRepositories["orders"] = {
      async findById(id) {
        return target.orders.find((order) => order._id.equals(id)) ?? null;
      },
      async markPaymentPaid(id, buyerId, paymentId) {
        const order = target.orders.find(
          (candidate) =>
            candidate._id.equals(id) &&
            candidate.buyerId === buyerId &&
            (candidate.status === "pending" ||
              candidate.status === "confirmed") &&
            (candidate.paymentStatus === undefined ||
              candidate.paymentStatus === "unpaid"),
        );
        if (!order) {
          return false;
        }
        order.paymentStatus = "paid";
        order.paymentId = paymentId;
        return true;
      },
      async markPaymentReview(id, buyerId, paymentId) {
        const order = target.orders.find(
          (candidate) =>
            candidate._id.equals(id) &&
            candidate.buyerId === buyerId &&
            candidate.paymentStatus !== "paid",
        );
        if (!order) {
          return false;
        }
        order.paymentStatus = "requires_review";
        order.paymentId = paymentId;
        return true;
      },
    };

    const payments: PaymentRepository = {
      async create(id, input) {
        if (
          target.payments.some(
            (payment) =>
              payment.orderId.equals(input.orderId) &&
              payment.status === "pending",
          )
        ) {
          throw new HttpError(409, "pending payment uniqueness conflict");
        }
        const now = new Date();
        const payment: PaymentRecord = {
          _id: id,
          ...input,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        };
        target.payments.push(payment);
      },
      async findByTransactionId(transactionId) {
        return (
          target.payments.find(
            (payment) => payment.transactionId === transactionId,
          ) ?? null
        );
      },
      async findPendingByOrder(orderId, buyerId) {
        return (
          target.payments.find(
            (payment) =>
              payment.orderId.equals(orderId) &&
              payment.buyerId === buyerId &&
              payment.status === "pending",
          ) ?? null
        );
      },
      async setGatewayUrl(id, gatewayUrl) {
        const payment = target.payments.find(
          (candidate) =>
            candidate._id.equals(id) && candidate.status === "pending",
        );
        if (!payment) {
          return false;
        }
        payment.gatewayUrl = gatewayUrl;
        return true;
      },
      async failInitialization(id) {
        const payment = target.payments.find(
          (candidate) =>
            candidate._id.equals(id) && candidate.status === "pending",
        );
        if (!payment) {
          return false;
        }
        payment.status = "failed";
        return true;
      },
      async setVerifiedStatus(
        id,
        currentStatuses: readonly PaymentStatus[],
        status,
        validationId,
      ) {
        if (failPaymentStatusUpdate) {
          return false;
        }
        const payment = target.payments.find(
          (candidate) =>
            candidate._id.equals(id) &&
            currentStatuses.includes(candidate.status),
        );
        if (!payment) {
          return false;
        }
        payment.status = status;
        payment.verifiedAt = new Date();
        payment.updatedAt = new Date();
        if (validationId !== undefined) {
          payment.validationId = validationId;
        }
        return true;
      },
      async cancelOtherPendingForOrder(orderId, exceptPaymentId) {
        for (const payment of target.payments) {
          if (
            payment.orderId.equals(orderId) &&
            !payment._id.equals(exceptPaymentId) &&
            payment.status === "pending"
          ) {
            payment.status = "cancelled";
            payment.updatedAt = new Date();
          }
        }
      },
      async ensureIndexes() {
        indexCalls += 1;
      },
    };

    return { orders, payments };
  }

  const publicRepositories = createRepositories(state);
  const orderRepository: Pick<
    OrderRepository,
    "findById" | "markPaymentPaid" | "markPaymentReview" | "ensureIndexes"
  > = {
    ...publicRepositories.orders,
    async ensureIndexes() {
      indexCalls += 1;
    },
  };
  const paymentRepository = publicRepositories.payments;

  const defaultProvider: PaymentProvider = {
    async initiate(request) {
      checkoutRequests.push(request);
      return {
        redirectUrl: `https://sandbox.sslcommerz.com/checkout?tran_id=${request.transactionId}`,
      };
    },
    async verifyCallback() {
      if (!verifiedCallback) {
        throw new HttpError(400, "No verified callback configured in test");
      }
      return verifiedCallback;
    },
  };
  const provider = providerOverride ?? defaultProvider;

  let transactionTail: Promise<void> = Promise.resolve();
  const runTransaction: PaymentTransactionRunner = async <
    Result extends object,
  >(
    operation: (
      transaction: PaymentTransactionRepositories,
    ) => Promise<Result>,
  ): Promise<Result> => {
    let release: (() => void) | undefined;
    const previous = transactionTail;
    transactionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;

    const draft = cloneState(state);
    try {
      const result = await operation(createRepositories(draft));
      state.orders = draft.orders;
      state.payments = draft.payments;
      return result;
    } finally {
      release?.();
    }
  };

  const service = createPaymentService(
    orderRepository,
    paymentRepository,
    provider,
    runTransaction,
  );

  return {
    service,
    state: () => state,
    checkoutRequests,
    setVerifiedCallback(callback: VerifiedPaymentCallback) {
      verifiedCallback = callback;
    },
    indexCalls: () => indexCalls,
  };
}

function errorWithStatus(statusCode: number) {
  return (error: unknown): boolean =>
    error instanceof HttpError && error.statusCode === statusCode;
}

test("payment initialization derives buyer and amount from verified records", async () => {
  const order = makeOrder({ totalAmount: 250 });
  const harness = createHarness(order);
  const result = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  const payment = harness.state().payments[0];

  assert.ok(payment);
  assert.equal(payment.buyerId, "buyer-1");
  assert.equal(payment.amount, 250);
  assert.equal(payment.currency, "BDT");
  assert.equal(payment.status, "pending");
  assert.match(result.transactionId, /^[a-f0-9]{30}$/);
  assert.equal(result.redirectUrl.includes(result.transactionId), true);
  assert.equal(harness.checkoutRequests[0]?.amount, "250.00");
  assert.equal(harness.checkoutRequests[0]?.customer.name, "Buyer Name");
  assert.equal(harness.checkoutRequests[0]?.customer.email, "buyer@example.test");
  assert.equal(harness.indexCalls(), 2);
  assert.equal(order.paymentStatus, "unpaid");
});

test("payment initialization rejects guests, non-buyers, other buyers, self-purchase, and ineligible orders", async () => {
  const order = makeOrder();
  const input = makeInitializationInput(order._id);
  const harness = createHarness(order);

  await assert.rejects(
    harness.service.initialize(input, null),
    errorWithStatus(401),
  );
  await assert.rejects(
    harness.service.initialize(input, makeSession("seller-1", "seller")),
    errorWithStatus(403),
  );
  await assert.rejects(
    harness.service.initialize(input, makeSession("other-buyer", "buyer")),
    errorWithStatus(404),
  );

  const ownOrder = makeOrder({ buyerId: "seller-1", sellerId: "seller-1" });
  await assert.rejects(
    createHarness(ownOrder).service.initialize(
      makeInitializationInput(ownOrder._id),
      makeSession("seller-1", "buyer"),
    ),
    errorWithStatus(403),
  );

  const invalidOrders: Array<{ order: OrderRecord; statusCode: number }> = [
    { order: makeOrder({ status: "cancelled" }), statusCode: 409 },
    { order: makeOrder({ paymentStatus: "paid" }), statusCode: 409 },
    { order: makeOrder({ totalAmount: 9.99 }), statusCode: 400 },
    { order: makeOrder({ totalAmount: 100.001 }), statusCode: 400 },
  ];
  for (const { order: invalidOrder, statusCode } of invalidOrders) {
    await assert.rejects(
      createHarness(invalidOrder).service.initialize(
        makeInitializationInput(invalidOrder._id),
        makeSession("buyer-1", "buyer"),
      ),
      errorWithStatus(statusCode),
    );
  }
});

test("pending checkout initialization is reused and protected client fields are rejected", async () => {
  const order = makeOrder({ totalAmount: 550 });
  const harness = createHarness(order);
  const input = {
    ...makeInitializationInput(order._id),
    amount: "1",
    currency: "USD",
    buyerId: "forged-buyer",
  };
  await assert.rejects(
    harness.service.initialize(input, makeSession("buyer-1", "buyer")),
    errorWithStatus(400),
  );
  const first = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  const second = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );

  assert.equal(first.paymentId.equals(second.paymentId), true);
  assert.equal(first.redirectUrl, second.redirectUrl);
  assert.equal(harness.checkoutRequests.length, 1);
  assert.equal(harness.checkoutRequests[0]?.amount, "550.00");
  assert.equal(harness.state().payments.length, 1);
});

test("payment intent is committed before provider initialization and its URL is saved before returning", async () => {
  const stateRef: { current?: MemoryState } = {};
  const provider: PaymentProvider = {
    async initiate(request) {
      const payment = stateRef.current?.payments[0];
      assert.ok(payment);
      assert.equal(payment.status, "pending");
      assert.equal(payment.gatewayUrl, undefined);
      assert.equal(payment.transactionId, request.transactionId);
      return {
        redirectUrl: "https://sandbox.sslcommerz.com/checkout/session",
      };
    },
    async verifyCallback() {
      throw new HttpError(400, "No callback expected");
    },
  };
  const harness = createHarness(makeOrder(), provider, false, stateRef);
  const order = harness.state().orders[0];
  assert.ok(order);

  const result = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  assert.equal(
    harness.state().payments[0]?.gatewayUrl,
    result.redirectUrl,
  );
});

test("failed provider initialization releases the pending-payment slot", async () => {
  const order = makeOrder();
  const provider: PaymentProvider = {
    async initiate() {
      throw new HttpError(502, "Provider is unavailable");
    },
    async verifyCallback() {
      throw new HttpError(400, "No callback expected");
    },
  };
  const harness = createHarness(order, provider);

  await assert.rejects(
    harness.service.initialize(
      makeInitializationInput(order._id),
      makeSession("buyer-1", "buyer"),
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 502,
  );
  assert.equal(harness.state().payments[0]?.status, "failed");
  assert.equal(harness.state().payments[0]?.gatewayUrl, undefined);
});

test("verified success atomically marks payment and owned order paid and is idempotent", async () => {
  const order = makeOrder();
  const harness = createHarness(order);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "verified-validation-id",
  });

  assert.deepEqual(await harness.service.handleCallback("success", {}), {
    status: "succeeded",
  });
  assert.deepEqual(await harness.service.handleCallback("ipn", {}), {
    status: "succeeded",
  });
  const finalOrder = harness.state().orders[0];
  const finalPayment = harness.state().payments[0];
  assert.equal(finalOrder?.paymentStatus, "paid");
  assert.equal(finalOrder?.paymentId?.equals(initialized.paymentId), true);
  assert.equal(finalPayment?.status, "succeeded");
  assert.equal(finalPayment?.validationId, "verified-validation-id");
});

test("signed failure and cancellation callbacks do not mark the order paid", async () => {
  const order = makeOrder();
  const harness = createHarness(order);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "failed",
    amountMinorUnits: 25_000,
    currency: "BDT",
  });
  assert.deepEqual(await harness.service.handleCallback("failure", {}), {
    status: "failed",
  });
  assert.equal(harness.state().orders[0]?.paymentStatus, "unpaid");
  assert.equal(harness.state().payments[0]?.status, "failed");

  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "cancelled",
    amountMinorUnits: 25_000,
    currency: "BDT",
  });
  await assert.rejects(
    harness.service.handleCallback("failure", {}),
    errorWithStatus(400),
  );
  assert.deepEqual(await harness.service.handleCallback("cancel", {}), {
    status: "failed",
  });
  assert.equal(harness.state().orders[0]?.paymentStatus, "unpaid");

  const cancelledOrder = makeOrder();
  const cancelledHarness = createHarness(cancelledOrder);
  const cancelledInitialization = await cancelledHarness.service.initialize(
    makeInitializationInput(cancelledOrder._id),
    makeSession("buyer-1", "buyer"),
  );
  cancelledHarness.setVerifiedCallback({
    transactionId: cancelledInitialization.transactionId,
    status: "cancelled",
    amountMinorUnits: 25_000,
    currency: "BDT",
  });
  assert.deepEqual(
    await cancelledHarness.service.handleCallback("cancel", {}),
    { status: "cancelled" },
  );
  assert.equal(cancelledHarness.state().payments[0]?.status, "cancelled");
});

test("verified success after a signed failure can complete payment", async () => {
  const order = makeOrder();
  const harness = createHarness(order);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );

  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "failed",
    amountMinorUnits: 25_000,
    currency: "BDT",
  });
  await harness.service.handleCallback("failure", {});
  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "late-success-validation",
  });
  assert.deepEqual(await harness.service.handleCallback("success", {}), {
    status: "succeeded",
  });
  assert.equal(harness.state().orders[0]?.paymentStatus, "paid");
  assert.equal(harness.state().payments[0]?.status, "succeeded");
});

test("verified success arriving after order cancellation is recorded for manual review", async () => {
  const order = makeOrder();
  const harness = createHarness(order);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  const changedOrder = harness.state().orders[0];
  assert.ok(changedOrder);
  changedOrder.status = "cancelled";

  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "late-validation",
  });
  assert.deepEqual(await harness.service.handleCallback("success", {}), {
    status: "succeeded",
  });
  assert.equal(harness.state().orders[0]?.paymentStatus, "requires_review");
  assert.equal(harness.state().payments[0]?.status, "succeeded");
});

test("a failed payment-record update rolls back the order paid update", async () => {
  const order = makeOrder();
  const harness = createHarness(order, undefined, true);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "validation-id",
  });

  await assert.rejects(
    harness.service.handleCallback("success", {}),
    errorWithStatus(409),
  );
  assert.equal(harness.state().orders[0]?.paymentStatus, "unpaid");
  assert.equal(harness.state().payments[0]?.status, "pending");
});

test("callbacks with unknown transactions or mismatched amounts cannot update records", async () => {
  const order = makeOrder();
  const harness = createHarness(order);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  harness.setVerifiedCallback({
    transactionId: "unknown-transaction",
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "validation",
  });
  await assert.rejects(
    harness.service.handleCallback("success", {}),
    errorWithStatus(404),
  );

  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "succeeded",
    amountMinorUnits: 24_999,
    currency: "BDT",
    validationId: "validation",
  });
  await assert.rejects(
    harness.service.handleCallback("success", {}),
    errorWithStatus(400),
  );
  assert.equal(harness.state().orders[0]?.paymentStatus, "unpaid");
  assert.equal(harness.state().payments[0]?.status, "pending");
});

test("a verified callback cannot mark an order paid after its buyer ownership changes", async () => {
  const order = makeOrder();
  const harness = createHarness(order);
  const initialized = await harness.service.initialize(
    makeInitializationInput(order._id),
    makeSession("buyer-1", "buyer"),
  );
  const currentOrder = harness.state().orders[0];
  assert.ok(currentOrder);
  currentOrder.buyerId = "different-buyer";
  harness.setVerifiedCallback({
    transactionId: initialized.transactionId,
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "validation-id",
  });

  assert.deepEqual(await harness.service.handleCallback("success", {}), {
    status: "requires_review",
  });
  assert.equal(harness.state().orders[0]?.paymentStatus, "unpaid");
  assert.equal(harness.state().orders[0]?.buyerId, "different-buyer");
  assert.equal(harness.state().payments[0]?.status, "requires_review");
});

test("concurrent payment initialization creates only one pending payment", async () => {
  const order = makeOrder();
  let initiatedCount = 0;
  const provider: PaymentProvider = {
    async initiate(request) {
      initiatedCount += 1;
      return {
        redirectUrl: `https://sandbox.sslcommerz.com/checkout?tran_id=${request.transactionId}`,
      };
    },
    async verifyCallback() {
      throw new HttpError(400, "No callback expected");
    },
  };
  const harness = createHarness(order, provider);
  const attempts = await Promise.allSettled([
    harness.service.initialize(
      makeInitializationInput(order._id),
      makeSession("buyer-1", "buyer"),
    ),
    harness.service.initialize(
      makeInitializationInput(order._id),
      makeSession("buyer-1", "buyer"),
    ),
  ]);
  assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
  assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
  assert.equal(initiatedCount, 1);
  assert.equal(harness.state().payments.filter((payment) => payment.status === "pending").length, 1);
});
