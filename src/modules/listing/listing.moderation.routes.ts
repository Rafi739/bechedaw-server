import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getListingService } from "./listing.service.js";
import type { ListingServiceProvider } from "./listing.controller.js";
import { createListingModerationController } from "./listing.moderation.controller.js";

export function createListingModerationRouter(
  getService: ListingServiceProvider = getListingService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createListingModerationController(getService);
  const adminOnly = [authenticate, requireRole("admin")];

  router.get("/", ...adminOnly, controller.list);
  router.get("/:id", ...adminOnly, controller.getById);
  router.patch("/:id/approve", ...adminOnly, controller.approve);
  router.patch("/:id/reject", ...adminOnly, controller.reject);

  return router;
}

export const listingModerationRouter = createListingModerationRouter();
