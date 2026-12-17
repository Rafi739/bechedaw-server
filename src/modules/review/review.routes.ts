import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getReviewService } from "./review.service.js";
import {
  createReviewController,
  type ReviewServiceProvider,
} from "./review.controller.js";

export function createReviewRouter(
  getService: ReviewServiceProvider = getReviewService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createReviewController(getService);

  router.post("/", authenticate, requireRole("buyer"), controller.create);
  return router;
}

export function createListingReviewRouter(
  getService: ReviewServiceProvider = getReviewService,
): Router {
  const router = Router();
  const controller = createReviewController(getService);

  router.get("/:id/reviews", controller.listByListing);
  return router;
}

export const reviewRouter = createReviewRouter();
export const listingReviewRouter = createListingReviewRouter();
