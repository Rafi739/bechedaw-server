import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getCategoryService } from "./category.service.js";
import {
  createCategoryController,
  type CategoryServiceProvider,
} from "./category.controller.js";

export function createCategoryRouter(
  getService: CategoryServiceProvider = getCategoryService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createCategoryController(getService);

  router.get("/", controller.listActive);
  router.post("/", authenticate, requireRole("admin"), controller.create);
  router.patch(
    "/:id",
    authenticate,
    requireRole("admin"),
    controller.update,
  );
  router.delete(
    "/:id",
    authenticate,
    requireRole("admin"),
    controller.delete,
  );

  return router;
}

export const categoryRouter = createCategoryRouter();
