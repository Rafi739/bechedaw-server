import { Router } from "express";
import { healthRouter } from "../modules/health/health.routes.js";
import { listingRouter } from "../modules/listing/listing.routes.js";
import { listingModerationRouter } from "../modules/listing/listing.moderation.routes.js";

export const apiRouter = Router();

apiRouter.use("/health", healthRouter);
apiRouter.use("/admin/listings/moderation", listingModerationRouter);
apiRouter.use("/listings", listingRouter);
