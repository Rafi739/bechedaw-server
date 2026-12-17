import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getOrderService } from "./order.service.js";
import {
  createOrderController,
  type OrderServiceProvider,
} from "./order.controller.js";

export function createOrderRouter(
  getService: OrderServiceProvider = getOrderService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createOrderController(getService);

  router.post("/", authenticate, requireRole("buyer"), controller.create);
  router.get("/my", authenticate, requireRole("buyer"), controller.listMine);
  router.patch(
    "/:id/cancel",
    authenticate,
    requireRole("buyer"),
    controller.cancel,
  );
  router.get("/:id", authenticate, controller.getById);

  return router;
}

export const orderRouter = createOrderRouter();
