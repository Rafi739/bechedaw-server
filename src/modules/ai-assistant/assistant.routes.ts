import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { getShoppingAssistantService } from "./assistant.service.js";
import {
  createShoppingAssistantController,
  type ShoppingAssistantServiceProvider,
} from "./assistant.controller.js";

export function createShoppingAssistantRouter(
  getService: ShoppingAssistantServiceProvider =
    getShoppingAssistantService,
): Router {
  const router = Router();
  const controller = createShoppingAssistantController(getService);
  const assistantRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        message: "Too many shopping assistant requests. Please try again later.",
      },
    },
  });

  router.post("/", assistantRateLimit, controller.respond);
  return router;
}

export const shoppingAssistantRouter = createShoppingAssistantRouter();
