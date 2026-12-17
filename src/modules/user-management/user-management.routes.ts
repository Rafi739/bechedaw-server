import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import {
  createUserManagementController,
  type UserManagementServiceProvider,
} from "./user-management.controller.js";
import { getUserManagementService } from "./user-management.service.js";

export function createUserManagementRouter(
  getService: UserManagementServiceProvider = getUserManagementService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createUserManagementController(getService);
  const adminOnly = [authenticate, requireRole("admin")];

  router.get("/", ...adminOnly, controller.list);
  router.get("/:id", ...adminOnly, controller.getById);
  router.patch("/:id/role", ...adminOnly, controller.updateRole);
  return router;
}

export const userManagementRouter = createUserManagementRouter();
