import type { Request } from "express";
import type { getAuth } from "./auth.js";

export type AuthSession = Awaited<
  ReturnType<typeof getAuth>
>["$Infer"]["Session"];

export type AuthSessionResolver = (
  request: Request,
) => Promise<AuthSession | null>;
