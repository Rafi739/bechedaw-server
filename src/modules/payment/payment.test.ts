import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  MongoClient,
  ObjectId,
  type CreateIndexesOptions,
  type Filter,
  type IndexSpecification,
  type OptionalUnlessRequiredId,
  type UpdateFilter,
} from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { Payment } from "./payment.model.js";
import {
  createPaymentRepository,
  type PaymentCollectionPort,
} from "./payment.repository.js";
import {
  createSslCommerzProvider,
  type PaymentCustomerDetails,
} from "./payment.provider.js";
import { paymentInitializationSchema } from "./payment.validation.js";

const storeId = "test-store";
const storePassword = "test-store-password";

function md5(value: string): string {
  return createHash("md5").update(value, "utf8").digest("hex");
}

function signedCallback(status: string): Record<string, string> {
  const fields: Record<string, string> = {
    amount: "250.00",
    currency: "BDT",
    status,
    tran_id: "txn-abc123",
    ...(status === "VALID" ? { val_id: "validation-123" } : {}),
  };
  const keys = Object.keys(fields).sort();
  const values: Array<[string, string]> = [
    ...keys.map((key) => [key, fields[key] ?? ""] as [string, string]),
    ["store_passwd", md5(storePassword)],
  ];
  values.sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return {
    ...fields,
    verify_key: keys.join(","),
    verify_sign: md5(values.map(([key, value]) => `${key}=${value}`).join("&")),
  };
}

function customer(): PaymentCustomerDetails {
  return {
    name: "Buyer Name",
    email: "buyer@example.test",
    phone: "+8801712345678",
    address: "12 Example Road",
    city: "Dhaka",
    postcode: "1207",
    country: "Bangladesh",
  };
}

function fakeResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("payment initialization schema requires contact details and rejects protected fields", () => {
  const validInput = {
    orderId: new ObjectId().toHexString(),
    phone: "+8801712345678",
    address: "12 Example Road",
    city: "Dhaka",
    postcode: "1207",
    country: "Bangladesh",
  };
  assert.equal(paymentInitializationSchema.safeParse(validInput).success, true);

  for (const extra of [
    { buyerId: "forged-buyer" },
    { amount: 1 },
    { currency: "USD" },
    { status: "succeeded" },
  ]) {
    assert.equal(
      paymentInitializationSchema.safeParse({ ...validInput, ...extra })
        .success,
      false,
    );
  }
  assert.equal(
    paymentInitializationSchema.safeParse({
      ...validInput,
      orderId: "not-an-object-id",
    }).success,
    false,
  );
});

test("payment repository uses conditional status updates and initializes unique indexes", async () => {
  const client = new MongoClient("mongodb://127.0.0.1:27017");
  const session = client.startSession();
  const id = new ObjectId();
  const orderId = new ObjectId();
  const inserted: OptionalUnlessRequiredId<Payment>[] = [];
  const indexes: Array<{
    index: IndexSpecification;
    options: CreateIndexesOptions | undefined;
  }> = [];
  const updateFilters: Filter<Payment>[] = [];
  const updateDocuments: UpdateFilter<Payment>[] = [];
  const sessions: Array<unknown> = [];
  const collection: PaymentCollectionPort = {
    async insertOne(document, options) {
      inserted.push(document);
      sessions.push(options?.session);
      return { insertedId: id };
    },
    async findOne(_filter, options) {
      sessions.push(options?.session);
      return null;
    },
    async updateOne(filter, update, options) {
      updateFilters.push(filter);
      updateDocuments.push(update);
      sessions.push(options?.session);
      return { matchedCount: 1 };
    },
    async updateMany(_filter, _update, options) {
      sessions.push(options?.session);
      return { modifiedCount: 0 };
    },
    async createIndex(index, options) {
      indexes.push({ index, options });
      return options?.name ?? "unnamed-index";
    },
  };

  try {
    const repository = createPaymentRepository(collection, session);
    await repository.create(id, {
      orderId,
      buyerId: "buyer-1",
      transactionId: "txn-abc",
      provider: "sslcommerz",
      amount: 250,
      currency: "BDT",
      gatewayUrl: "https://sandbox.sslcommerz.com/checkout",
    });
    await repository.findPendingByOrder(orderId, "buyer-1");
    assert.equal(
      await repository.setVerifiedStatus(
        id,
        ["pending"],
        "succeeded",
        "validation-id",
      ),
      true,
    );
    await repository.cancelOtherPendingForOrder(orderId, id);
    await repository.ensureIndexes();

    assert.equal(inserted[0]?.status, "pending");
    assert.deepEqual(updateFilters[0], {
      _id: id,
      status: { $in: ["pending"] },
    });
    assert.equal(updateDocuments[0]?.$set?.status, "succeeded");
    assert.equal(updateDocuments[0]?.$set?.validationId, "validation-id");
    assert.equal(sessions.every((usedSession) => usedSession === session), true);
    assert.deepEqual(
      indexes.map(({ options }) => options?.name),
      [
        "payments_transaction_id_unique",
        "payments_one_pending_per_order",
        "payments_buyer_created",
      ],
    );
    assert.equal(indexes[0]?.options?.unique, true);
    assert.deepEqual(indexes[1]?.options?.partialFilterExpression, {
      status: "pending",
    });
  } finally {
    await session.endSession();
    await client.close();
  }
});

test("SSLCommerz checkout uses the configured provider host and fixed callback routes", async () => {
  const captured: Array<{ url: URL; init: RequestInit | undefined }> = [];
  const provider = createSslCommerzProvider(
    {
      storeId,
      storePassword,
      sandbox: true,
      callbackBaseUrl: "https://api.example.test",
    },
    async (input, init) => {
      captured.push({ url: new URL(input.toString()), init });
      return fakeResponse({
        status: "SUCCESS",
        GatewayPageURL:
          "https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=checkout",
      });
    },
  );

  const result = await provider.initiate({
    transactionId: "txn-abc123",
    amount: "250.00",
    productName: "Used camera",
    customer: customer(),
  });

  assert.equal(
    captured[0]?.url.href,
    "https://sandbox.sslcommerz.com/gwprocess/v4/api.php",
  );
  assert.equal(captured[0]?.init?.method, "POST");
  const postedFields = new URLSearchParams(String(captured[0]?.init?.body));
  assert.equal(postedFields.get("total_amount"), "250.00");
  assert.equal(postedFields.get("currency"), "BDT");
  assert.equal(postedFields.get("tran_id"), "txn-abc123");
  assert.equal(postedFields.get("success_url"), "https://api.example.test/api/payments/callbacks/success");
  assert.equal(postedFields.get("fail_url"), "https://api.example.test/api/payments/callbacks/failure");
  assert.equal(postedFields.get("cancel_url"), "https://api.example.test/api/payments/callbacks/cancel");
  assert.equal(postedFields.get("ipn_url"), "https://api.example.test/api/payments/callbacks/ipn");
  assert.equal(postedFields.get("store_passwd"), storePassword);
  assert.equal(
    result.redirectUrl,
    "https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=checkout",
  );
});

test("SSLCommerz callback requires the official signature and validates successful payments server-side", async () => {
  let validationCalls = 0;
  const provider = createSslCommerzProvider(
    {
      storeId,
      storePassword,
      sandbox: false,
      callbackBaseUrl: "https://api.example.test",
    },
    async (input) => {
      validationCalls += 1;
      const url = new URL(input.toString());
      assert.equal(
        url.href.startsWith(
          "https://securepay.sslcommerz.com/validator/api/validationserverAPI.php?",
        ),
        true,
      );
      assert.equal(url.searchParams.get("tran_id"), null);
      assert.equal(url.searchParams.get("val_id"), "validation-123");
      assert.equal(url.searchParams.get("store_id"), storeId);
      assert.equal(url.searchParams.get("store_passwd"), storePassword);
      return fakeResponse({
        status: "VALID",
        tran_id: "txn-abc123",
        val_id: "validation-123",
        amount: "250.00",
        currency: "BDT",
        currency_type: "BDT",
      });
    },
  );

  const invalid = signedCallback("VALID");
  invalid.amount = "1.00";
  await assert.rejects(
    provider.verifyCallback(invalid),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  );
  assert.equal(validationCalls, 0);

  const valid = await provider.verifyCallback(signedCallback("VALID"));
  assert.deepEqual(valid, {
    transactionId: "txn-abc123",
    status: "succeeded",
    amountMinorUnits: 25_000,
    currency: "BDT",
    validationId: "validation-123",
  });
  assert.equal(validationCalls, 1);
});

test("SSLCommerz server validation rejects transaction, amount, and currency mismatches", async () => {
  const mismatches: Array<{
    tran_id: string;
    amount: string;
    currency_type: string;
  }> = [
    { tran_id: "another-transaction", amount: "250.00", currency_type: "BDT" },
    { tran_id: "txn-abc123", amount: "249.99", currency_type: "BDT" },
    { tran_id: "txn-abc123", amount: "250.00", currency_type: "USD" },
  ];

  for (const mismatch of mismatches) {
    const provider = createSslCommerzProvider(
      {
        storeId,
        storePassword,
        sandbox: true,
        callbackBaseUrl: "https://api.example.test",
      },
      async () =>
        fakeResponse({
          status: "VALID",
          val_id: "validation-123",
          ...mismatch,
        }),
    );
    await assert.rejects(
      provider.verifyCallback(signedCallback("VALID")),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
});

test("SSLCommerz failure and cancellation callbacks require signed exact BDT amounts", async () => {
  let providerCalls = 0;
  const provider = createSslCommerzProvider(
    {
      storeId,
      storePassword,
      sandbox: true,
      callbackBaseUrl: "https://api.example.test",
    },
    async () => {
      providerCalls += 1;
      return fakeResponse({});
    },
  );

  assert.deepEqual(await provider.verifyCallback(signedCallback("FAILED")), {
    transactionId: "txn-abc123",
    status: "failed",
    amountMinorUnits: 25_000,
    currency: "BDT",
  });
  assert.deepEqual(
    await provider.verifyCallback(signedCallback("CANCELLED")),
    {
      transactionId: "txn-abc123",
      status: "cancelled",
      amountMinorUnits: 25_000,
      currency: "BDT",
    },
  );
  assert.equal(providerCalls, 0);

  const mismatchedCurrency = signedCallback("FAILED");
  mismatchedCurrency.currency = "USD";
  const signedWithMismatch = (() => {
    const fields = Object.fromEntries(
      Object.entries(mismatchedCurrency).filter(
        ([key]) => key !== "verify_key" && key !== "verify_sign",
      ),
    );
    const keys = Object.keys(fields).sort();
    const signedFields: Array<[string, string]> = [
      ...keys.map((key) => [key, fields[key] ?? ""] as [string, string]),
      ["store_passwd", md5(storePassword)],
    ];
    signedFields.sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return {
      ...mismatchedCurrency,
      verify_key: keys.join(","),
      verify_sign: md5(
        signedFields.map(([key, value]) => `${key}=${value}`).join("&"),
      ),
    };
  })();
  await assert.rejects(
    provider.verifyCallback(signedWithMismatch),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  );
});

test("SSLCommerz provider rejects untrusted checkout URLs and amounts outside provider limits", async () => {
  let calls = 0;
  const provider = createSslCommerzProvider(
    {
      storeId,
      storePassword,
      sandbox: true,
      callbackBaseUrl: "https://api.example.test",
    },
    async () => {
      calls += 1;
      return fakeResponse({
        status: "SUCCESS",
        GatewayPageURL: "https://attacker.example.test/checkout",
      });
    },
  );

  await assert.rejects(
    provider.initiate({
      transactionId: "txn-abc123",
      amount: "250.00",
      productName: "Used camera",
      customer: customer(),
    }),
    (error: unknown) => error instanceof HttpError && error.statusCode === 502,
  );
  await assert.rejects(
    provider.initiate({
      transactionId: "txn-abc123",
      amount: "9.99",
      productName: "Used camera",
      customer: customer(),
    }),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  );
  assert.equal(calls, 1);
});
