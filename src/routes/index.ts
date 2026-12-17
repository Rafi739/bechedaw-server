import { Router } from "express";
import { dashboardRouter } from "../modules/admin-dashboard/dashboard.routes.js";
import { healthRouter } from "../modules/health/health.routes.js";
import { listingRouter } from "../modules/listing/listing.routes.js";
import { listingModerationRouter } from "../modules/listing/listing.moderation.routes.js";
import { orderRouter } from "../modules/order/order.routes.js";
import { sellerOrderRouter } from "../modules/order/seller-order.routes.js";
import { paymentRouter } from "../modules/payment/payment.routes.js";
import { userManagementRouter } from "../modules/user-management/user-management.routes.js";
import {
  listingReviewRouter,
  reviewRouter,
} from "../modules/review/review.routes.js";

export const apiRouter = Router();

apiRouter.use("/health", healthRouter);
apiRouter.use("/orders", orderRouter);
apiRouter.use("/seller/orders", sellerOrderRouter);
apiRouter.use("/payments", paymentRouter);
apiRouter.use("/reviews", reviewRouter);
apiRouter.use("/admin/dashboard", dashboardRouter);
apiRouter.use("/admin/users", userManagementRouter);
apiRouter.use("/listings", listingReviewRouter);
apiRouter.use("/admin/listings/moderation", listingModerationRouter);
apiRouter.use("/listings", listingRouter);
