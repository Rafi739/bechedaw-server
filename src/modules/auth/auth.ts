import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins/jwt";
import { z } from "zod";
import { env } from "../../config/env.js";
import { getDatabase } from "../../config/database.js";
import { USER_ROLES } from "./roles.js";

function initializeAuth() {
  return getDatabase().then((database) =>
    betterAuth({
      appName: "Bechedaw.com",
      baseURL: env.BETTER_AUTH_URL,
      secret: env.BETTER_AUTH_SECRET,
      emailAndPassword: {
        enabled: true,
      },
      trustedOrigins: env.CORS_ORIGINS,
      database: mongodbAdapter(database),
      advanced: {
        useSecureCookies: env.NODE_ENV === "production",
      },
      user: {
        additionalFields: {
          role: {
            type: "string",
            required: false,
            defaultValue: "buyer",
            input: false,
            validator: {
              input: z.enum(USER_ROLES),
            },
          },
        },
      },
      plugins: [jwt()],
    }),
  );
}

type AuthInstance = Awaited<ReturnType<typeof initializeAuth>>;

let authPromise: Promise<AuthInstance> | undefined;

export function getAuth(): Promise<AuthInstance> {
  if (!authPromise) {
    authPromise = initializeAuth().catch((error: unknown) => {
      authPromise = undefined;
      throw error;
    });
  }

  return authPromise;
}

