import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import {
  createDashboardController,
  type DashboardServiceProvider,
} from "./dashboard.controller.js";
import { getDashboardAnalyticsService } from "./dashboard.service.js";

export function createDashboardRouter(
  getService: DashboardServiceProvider = getDashboardAnalyticsService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createDashboardController(getService);

  router.get(
    "/overview",
    authenticate,
    requireRole("admin"),
    controller.overview,
  );
  return router;
}

export const dashboardRouter = createDashboardRouter();
