import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getOrderService } from "./order.service.js";
import {
  createOrderController,
  type OrderServiceProvider,
} from "./order.controller.js";

export function createSellerOrderRouter(
  getService: OrderServiceProvider = getOrderService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createOrderController(getService);
  const sellerOnly = [authenticate, requireRole("seller")];

  router.get("/", ...sellerOnly, controller.listSeller);
  router.patch("/:id/confirm", ...sellerOnly, controller.confirm);
  router.patch("/:id/reject", ...sellerOnly, controller.reject);
  router.patch("/:id/deliver", ...sellerOnly, controller.deliver);

  return router;
}

export const sellerOrderRouter = createSellerOrderRouter();
