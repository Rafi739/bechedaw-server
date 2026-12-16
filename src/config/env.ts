import { z } from "zod";

const corsOriginSchema = z.string().url();

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().trim().min(1).default("127.0.0.1"),
    MONGODB_URI: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) =>
          value.startsWith("mongodb://") ||
          value.startsWith("mongodb+srv://"),
        "must start with mongodb:// or mongodb+srv://",
      )
      .optional(),
    MONGODB_DB_NAME: z.string().trim().min(1).default("bechedaw"),
    CORS_ORIGINS: z.string().optional(),
  })
  .superRefine((values, context) => {
    if (values.NODE_ENV === "production") {
      if (!values.MONGODB_URI) {
        context.addIssue({
          code: "custom",
          path: ["MONGODB_URI"],
          message: "is required in production",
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
        .map((origin) => origin.trim())
        .filter(Boolean);
      const result = z.array(corsOriginSchema).safeParse(origins);

      if (!result.success) {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: "must be a comma-separated list of valid origin URLs",
        });
      }
    }
  });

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
        .map((origin) => origin.trim())
        .filter(Boolean);

export const env = {
  ...parsedEnv.data,
  CORS_ORIGINS: corsOrigins,
};
