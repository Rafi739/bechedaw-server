import express, { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getPaymentService } from "./payment.service.js";
import {
  createPaymentController,
  type PaymentServiceProvider,
} from "./payment.controller.js";

export function createPaymentRouter(
  getService: PaymentServiceProvider = getPaymentService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createPaymentController(getService);
  const parseProviderForm = express.urlencoded({
    extended: false,
    limit: "32kb",
    parameterLimit: 100,
  });

  router.post(
    "/initialize",
    authenticate,
    requireRole("buyer"),
    controller.initialize,
  );
  router.post("/callbacks/success", parseProviderForm, controller.success);
  router.post("/callbacks/failure", parseProviderForm, controller.failure);
  router.post("/callbacks/cancel", parseProviderForm, controller.cancel);
  router.post("/callbacks/ipn", parseProviderForm, controller.ipn);

  return router;
}

export const paymentRouter = createPaymentRouter();
