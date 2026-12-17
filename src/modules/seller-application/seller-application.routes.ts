import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getSellerApplicationService } from "./seller-application.service.js";
import {
  createSellerApplicationController,
  type SellerApplicationServiceProvider,
} from "./seller-application.controller.js";

export function createSellerApplicationRouter(
  getService: SellerApplicationServiceProvider =
    getSellerApplicationService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createSellerApplicationController(getService);

  router.post("/", authenticate, requireRole("buyer"), controller.submit);
  router.get("/mine", authenticate, controller.mine);

  return router;
}

export function createSellerApplicationAdminRouter(
  getService: SellerApplicationServiceProvider =
    getSellerApplicationService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createSellerApplicationController(getService);
  const adminOnly = [authenticate, requireRole("admin")];

  router.get("/", ...adminOnly, controller.list);
  router.get("/:id", ...adminOnly, controller.getById);
  router.patch("/:id/approve", ...adminOnly, controller.approve);
  router.patch("/:id/reject", ...adminOnly, controller.reject);

  return router;
}

export const sellerApplicationRouter = createSellerApplicationRouter();
export const sellerApplicationAdminRouter =
  createSellerApplicationAdminRouter();
