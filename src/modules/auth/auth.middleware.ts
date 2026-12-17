import { fromNodeHeaders } from "better-auth/node";
import type { Request, RequestHandler } from "express";
import { HttpError } from "../../utils/http-error.js";
import { isUserRole, type UserRole } from "./roles.js";
import type { AuthSession, AuthSessionResolver } from "./auth.types.js";

async function resolveBetterAuthSession(
  request: Request,
): Promise<AuthSession | null> {
  const { getAuth } = await import("./auth.js");
  const auth = await getAuth();

  return auth.api.getSession({
    headers: fromNodeHeaders(request.headers),
    query: { disableCookieCache: true },
  });
}

export function createRequireAuth(
  resolveSession: AuthSessionResolver,
): RequestHandler {
  return async (request, _response, next) => {
    try {
      const authSession = await resolveSession(request);

      if (!authSession) {
        next(new HttpError(401, "Authentication required"));
        return;
      }

      request.auth = authSession;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const requireAuth = createRequireAuth(resolveBetterAuthSession);

export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  return (request, _response, next) => {
    const authSession = request.auth;

    if (!authSession) {
      next(new HttpError(401, "Authentication required"));
      return;
    }

    const role: unknown = authSession.user.role;

    if (!isUserRole(role) || !allowedRoles.includes(role)) {
      next(new HttpError(403, "Insufficient permissions"));
      return;
    }

    next();
  };
}
