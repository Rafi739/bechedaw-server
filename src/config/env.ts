import { z } from "zod";
import { resolveHost } from "./runtime-settings.js";

const corsOriginSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname.length > 0 &&
      url.origin === value
    );
  }, "must be an HTTP(S) origin only, without a path, query, fragment, or credentials");

const optionalEnvValue = z.preprocess(
  (value: unknown) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().min(1).optional(),
);

const paymentCallbackBaseUrlSchema = z.preprocess(
  (value: unknown) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  z
    .string()
    .trim()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.hostname.length > 0 &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password
      );
    }, "must be an HTTP(S) backend origin without a path, query, fragment, or credentials")
    .optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().trim().min(1).optional(),
    MONGODB_URI: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) =>
          value.startsWith("mongodb://") ||
          value.startsWith("mongodb+srv://"),
        "must start with mongodb:// or mongodb+srv://",
      ),
    MONGODB_DB_NAME: z.string().trim().min(1),
    BETTER_AUTH_URL: z.string().url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    CORS_ORIGINS: z.string().optional(),
    GEMINI_API_KEY: optionalEnvValue,
    GEMINI_MODEL: z.string().trim().min(1).default("gemini-2.5-flash"),
    SSLCOMMERZ_STORE_ID: optionalEnvValue,
    SSLCOMMERZ_STORE_PASSWORD: optionalEnvValue,
    SSLCOMMERZ_SANDBOX: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    SSLCOMMERZ_CALLBACK_BASE_URL: paymentCallbackBaseUrlSchema,
  })
  .superRefine((values, context) => {
    if (values.NODE_ENV === "production") {
      if (
        URL.canParse(values.BETTER_AUTH_URL) &&
        new URL(values.BETTER_AUTH_URL).protocol !== "https:"
      ) {
        context.addIssue({
          code: "custom",
          path: ["BETTER_AUTH_URL"],
          message: "must use HTTPS in production",
        });
      }

      if (!values.CORS_ORIGINS?.trim()) {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: "must list at least one allowed origin in production",
        });
      }
    }

    if (values.CORS_ORIGINS !== undefined) {
      const origins = values.CORS_ORIGINS.split(",")
        .map((origin) => origin.trim());
      const result = z.array(corsOriginSchema).safeParse(origins);

      if (!result.success) {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message:
            "must be a comma-separated list of HTTP(S) origins without paths, query strings, or fragments",
        });
      }
    }

    const paymentConfig = {
      SSLCOMMERZ_STORE_ID: values.SSLCOMMERZ_STORE_ID,
      SSLCOMMERZ_STORE_PASSWORD: values.SSLCOMMERZ_STORE_PASSWORD,
      SSLCOMMERZ_CALLBACK_BASE_URL: values.SSLCOMMERZ_CALLBACK_BASE_URL,
    };
    const hasPaymentConfig = Object.values(paymentConfig).some(
      (value) => value !== undefined,
    );

    if (hasPaymentConfig) {
      for (const [key, value] of Object.entries(paymentConfig)) {
        if (value === undefined) {
          context.addIssue({
            code: "custom",
            path: [key],
            message: "is required when SSLCommerz is configured",
          });
        }
      }
    }

    if (
      values.NODE_ENV === "production" &&
      values.SSLCOMMERZ_CALLBACK_BASE_URL !== undefined &&
      new URL(values.SSLCOMMERZ_CALLBACK_BASE_URL).protocol !== "https:"
    ) {
      context.addIssue({
        code: "custom",
        path: ["SSLCOMMERZ_CALLBACK_BASE_URL"],
        message: "must use HTTPS in production",
      });
    }
  })
  .transform((values) => ({
    ...values,
    HOST: resolveHost(values.NODE_ENV, values.HOST),
  }));

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  const issues = parsedEnv.error.issues
    .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
    .join("\n");

  throw new Error(`Invalid environment configuration:\n${issues}`);
}

const corsOrigins =
  parsedEnv.data.CORS_ORIGINS === undefined
    ? ["http://localhost:3000"]
    : parsedEnv.data.CORS_ORIGINS.split(",")
        .map((origin) => origin.trim());

export const env = {
  ...parsedEnv.data,
  CORS_ORIGINS: corsOrigins,
};
