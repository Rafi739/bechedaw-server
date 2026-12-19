import { Router, type RequestHandler } from "express";
import { requireAuth, requireRole } from "../auth/auth.middleware.js";
import { getListingService } from "./listing.service.js";
import {
  createListingController,
  type ListingServiceProvider,
} from "./listing.controller.js";

export function createListingRouter(
  getService: ListingServiceProvider = getListingService,
  authenticate: RequestHandler = requireAuth,
): Router {
  const router = Router();
  const controller = createListingController(getService);

  router.get("/", controller.listPublic);
  router.get(
    "/mine",
    authenticate,
    requireRole("seller"),
    controller.listMine,
  );
  router.get(
    "/mine/:id",
    authenticate,
    requireRole("seller"),
    controller.getMineById,
  );
  router.get("/:id", controller.getPublicById);
  router.post("/", authenticate, requireRole("seller"), controller.create);
  router.patch(
    "/:id",
    authenticate,
    requireRole("seller"),
    controller.update,
  );
  router.delete(
    "/:id",
    authenticate,
    requireRole("seller"),
    controller.delete,
  );

  return router;
}

export const listingRouter = createListingRouter();
