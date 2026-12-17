import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { HttpError } from "../../utils/http-error.js";

export const PAYMENT_CURRENCY = "BDT" as const;

export type PaymentCustomerDetails = {
  name: string;
  email: string;
  phone: string;
  address: string;
  address2?: string | undefined;
  city: string;
  postcode: string;
  country: string;
};

export type PaymentCheckoutRequest = {
  transactionId: string;
  amount: string;
  productName: string;
  customer: PaymentCustomerDetails;
};

export type VerifiedPaymentCallback = {
  transactionId: string;
  status: "succeeded" | "failed" | "cancelled";
  amountMinorUnits: number;
  currency: typeof PAYMENT_CURRENCY;
  validationId?: string | undefined;
};

export interface PaymentProvider {
  initiate(request: PaymentCheckoutRequest): Promise<{ redirectUrl: string }>;
  verifyCallback(payload: unknown): Promise<VerifiedPaymentCallback>;
}

export type SslCommerzProviderConfig = {
  storeId: string | undefined;
  storePassword: string | undefined;
  sandbox: boolean;
  callbackBaseUrl: string | undefined;
};

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const checkoutResponseSchema = z
  .object({
    status: z.string(),
    GatewayPageURL: z.string().optional(),
  })
  .passthrough();

const validationResponseSchema = z
  .object({
    status: z.string(),
    tran_id: z.string(),
    val_id: z.string(),
    amount: z.string(),
    currency: z.string().optional(),
    currency_type: z.string().optional(),
  })
  .passthrough();

const callbackFormSchema = z.record(z.string(), z.string());

const providerResponseTimeoutMs = 10_000;
const minimumAmountMinorUnits = 1_000;
const maximumAmountMinorUnits = 50_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAmountMinorUnits(value: string): number | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) {
    return undefined;
  }

  const majorUnits = Number(match[1]);
  const minorUnits = Number((match[2] ?? "").padEnd(2, "0"));
  const total = majorUnits * 100 + minorUnits;
  return Number.isSafeInteger(total) ? total : undefined;
}

function assertValidAmount(amountMinorUnits: number): void {
  if (
    !Number.isSafeInteger(amountMinorUnits) ||
    amountMinorUnits < minimumAmountMinorUnits ||
    amountMinorUnits > maximumAmountMinorUnits
  ) {
    throw new HttpError(400, "Order amount is outside SSLCommerz limits");
  }
}

function md5(value: string): string {
  return createHash("md5").update(value, "utf8").digest("hex");
}

function verifyCallbackSignature(
  payload: Record<string, string>,
  storePassword: string,
): boolean {
  const signature = payload.verify_sign;
  const verifyKeys = payload.verify_key?.split(",");

  if (
    !signature ||
    !/^[a-f0-9]{32}$/i.test(signature) ||
    !verifyKeys ||
    verifyKeys.length === 0 ||
    verifyKeys.length > 50
  ) {
    return false;
  }

  const uniqueKeys = new Set(verifyKeys);
  if (
    uniqueKeys.size !== verifyKeys.length ||
    !uniqueKeys.has("tran_id") ||
    !uniqueKeys.has("status") ||
    !uniqueKeys.has("amount") ||
    (!uniqueKeys.has("currency") && !uniqueKeys.has("currency_type")) ||
    ((payload.status === "VALID" || payload.status === "VALIDATED") &&
      !uniqueKeys.has("val_id")) ||
    verifyKeys.some(
      (key) =>
        !/^[a-zA-Z0-9_]+$/.test(key) ||
        key === "store_passwd" ||
        key === "verify_sign" ||
        key === "verify_key" ||
        payload[key] === undefined,
    )
  ) {
    return false;
  }

  const signatureFields: Array<[string, string]> = verifyKeys.map((key) => [
    key,
    payload[key] ?? "",
  ]);
  signatureFields.push(["store_passwd", md5(storePassword)]);
  signatureFields.sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );

  const message = signatureFields
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const expected = Buffer.from(md5(message), "hex");
  const received = Buffer.from(signature, "hex");
  return (
    expected.length === received.length && timingSafeEqual(expected, received)
  );
}

function getCallbackCurrency(payload: Record<string, string>): string {
  return (payload.currency_type ?? payload.currency ?? "").toUpperCase();
}

function assertProviderConfiguration(
  config: SslCommerzProviderConfig,
): asserts config is SslCommerzProviderConfig & {
  storeId: string;
  storePassword: string;
  callbackBaseUrl: string;
} {
  if (!config.storeId || !config.storePassword || !config.callbackBaseUrl) {
    throw new HttpError(503, "SSLCommerz is not configured");
  }
}

export function createSslCommerzProvider(
  config: SslCommerzProviderConfig,
  fetchImpl: FetchLike = fetch,
): PaymentProvider {
  const providerOrigin = config.sandbox
    ? "https://sandbox.sslcommerz.com"
    : "https://securepay.sslcommerz.com";

  async function fetchJson(url: URL, init?: RequestInit): Promise<unknown> {
    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(providerResponseTimeoutMs),
      });
      if (!response.ok) {
        throw new HttpError(502, "SSLCommerz request failed");
      }
      const body: unknown = await response.json();
      if (!isRecord(body)) {
        throw new HttpError(502, "SSLCommerz returned an invalid response");
      }
      return body;
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      throw new HttpError(502, "SSLCommerz is unavailable");
    }
  }

  async function validateTransaction(
    validationId: string,
  ): Promise<z.output<typeof validationResponseSchema>> {
    assertProviderConfiguration(config);
    const url = new URL(
      "/validator/api/validationserverAPI.php",
      providerOrigin,
    );
    url.search = new URLSearchParams({
      val_id: validationId,
      store_id: config.storeId,
      store_passwd: config.storePassword,
      v: "1",
      format: "json",
    }).toString();

    const body = await fetchJson(url);
    const parsed = validationResponseSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpError(502, "SSLCommerz returned an invalid validation response");
    }
    return parsed.data;
  }

  return {
    async initiate(request): Promise<{ redirectUrl: string }> {
      assertProviderConfiguration(config);
      const amountMinorUnits = parseAmountMinorUnits(request.amount);
      if (amountMinorUnits === undefined) {
        throw new HttpError(400, "Invalid payment amount");
      }
      assertValidAmount(amountMinorUnits);

      const callbackBaseUrl = new URL(config.callbackBaseUrl).origin;
      const callbackUrl = (name: string) =>
        new URL(`/api/payments/callbacks/${name}`, `${callbackBaseUrl}/`).href;
      const form = new URLSearchParams({
        store_id: config.storeId,
        store_passwd: config.storePassword,
        total_amount: request.amount,
        currency: PAYMENT_CURRENCY,
        tran_id: request.transactionId,
        success_url: callbackUrl("success"),
        fail_url: callbackUrl("failure"),
        cancel_url: callbackUrl("cancel"),
        ipn_url: callbackUrl("ipn"),
        cus_name: request.customer.name,
        cus_email: request.customer.email,
        cus_add1: request.customer.address,
        cus_city: request.customer.city,
        cus_postcode: request.customer.postcode,
        cus_country: request.customer.country,
        cus_phone: request.customer.phone,
        shipping_method: "YES",
        num_of_item: "1",
        product_name: request.productName,
        product_category: "marketplace",
        product_profile: "physical-goods",
        ship_name: request.customer.name,
        ship_add1: request.customer.address,
        ship_city: request.customer.city,
        ship_postcode: request.customer.postcode,
        ship_country: request.customer.country,
      });
      if (request.customer.address2 !== undefined) {
        form.set("cus_add2", request.customer.address2);
        form.set("ship_add2", request.customer.address2);
      }

      const responseBody = await fetchJson(
        new URL("/gwprocess/v4/api.php", providerOrigin),
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
          },
          body: form,
        },
      );
      const parsed = checkoutResponseSchema.safeParse(responseBody);
      if (!parsed.success || parsed.data.status !== "SUCCESS") {
        throw new HttpError(502, "SSLCommerz could not initialize checkout");
      }

      const redirectUrl = parsed.data.GatewayPageURL;
      if (redirectUrl === undefined) {
        throw new HttpError(502, "SSLCommerz returned no checkout URL");
      }
      let gatewayUrl: URL;
      try {
        gatewayUrl = new URL(redirectUrl);
      } catch {
        throw new HttpError(502, "SSLCommerz returned an invalid checkout URL");
      }
      if (
        gatewayUrl.protocol !== "https:" ||
        gatewayUrl.hostname !== new URL(providerOrigin).hostname
      ) {
        throw new HttpError(502, "SSLCommerz returned an invalid checkout URL");
      }
      return { redirectUrl: gatewayUrl.href };
    },

    async verifyCallback(payload): Promise<VerifiedPaymentCallback> {
      assertProviderConfiguration(config);
      const parsedPayload = callbackFormSchema.safeParse(payload);
      if (!parsedPayload.success) {
        throw new HttpError(400, "Invalid payment callback");
      }
      const fields = parsedPayload.data;
      if (!verifyCallbackSignature(fields, config.storePassword)) {
        throw new HttpError(400, "Invalid payment callback signature");
      }

      const transactionId = fields.tran_id;
      const status = fields.status;
      const callbackAmount = parseAmountMinorUnits(fields.amount ?? "");
      const callbackCurrency = getCallbackCurrency(fields);
      if (
        !transactionId ||
        callbackAmount === undefined ||
        callbackCurrency !== PAYMENT_CURRENCY
      ) {
        throw new HttpError(400, "Invalid payment callback");
      }

      if (status === "FAILED" || status === "CANCELLED") {
        return {
          transactionId,
          status: status === "FAILED" ? "failed" : "cancelled",
          amountMinorUnits: callbackAmount,
          currency: PAYMENT_CURRENCY,
        };
      }
      if (status !== "VALID" && status !== "VALIDATED") {
        throw new HttpError(400, "Unsupported payment callback status");
      }

      const validationId = fields.val_id;
      if (!validationId) {
        throw new HttpError(400, "Payment callback is missing validation ID");
      }
      const validation = await validateTransaction(validationId);
      const validationStatus = validation.status.toUpperCase();
      const validationAmount = parseAmountMinorUnits(validation.amount);
      const validationCurrency = (
        validation.currency_type ??
        validation.currency ??
        ""
      ).toUpperCase();

      if (
        (validationStatus !== "VALID" && validationStatus !== "VALIDATED") ||
        validation.tran_id !== transactionId ||
        validation.val_id !== validationId ||
        validationAmount === undefined ||
        validationAmount !== callbackAmount ||
        validationCurrency !== PAYMENT_CURRENCY
      ) {
        throw new HttpError(400, "Payment validation did not match the callback");
      }

      return {
        transactionId,
        status: "succeeded",
        amountMinorUnits: validationAmount,
        currency: PAYMENT_CURRENCY,
        validationId,
      };
    },
  };
}
