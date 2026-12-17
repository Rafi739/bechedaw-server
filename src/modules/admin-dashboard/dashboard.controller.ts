import type { RequestHandler } from "express";
import type { DashboardAnalyticsService } from "./dashboard.service.js";

export type DashboardServiceProvider = () => Promise<DashboardAnalyticsService>;

export function createDashboardController(
  getService: DashboardServiceProvider,
) {
  return {
    overview: (async (request, response, next) => {
      try {
        const overview = await (await getService()).getOverview(request.auth);
        response.json({ overview });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
