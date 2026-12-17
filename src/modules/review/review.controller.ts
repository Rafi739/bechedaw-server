import type { RequestHandler } from "express";
import type { PublicReviewPage } from "./review.service.js";
import type { ReviewService } from "./review.service.js";

export type ReviewServiceProvider = () => Promise<ReviewService>;

function reviewPageResponse(page: PublicReviewPage) {
  return {
    items: page.items,
    pagination: {
      page: page.page,
      pageSize: page.pageSize,
      totalItems: page.totalItems,
      totalPages: page.totalPages,
    },
  };
}

export function createReviewController(getService: ReviewServiceProvider) {
  return {
    create: (async (request, response, next) => {
      try {
        const review = await (await getService()).create(
          request.body,
          request.auth,
        );
        response.status(201).json({ item: review });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    listByListing: (async (request, response, next) => {
      try {
        const page = await (await getService()).listByListing(
          request.params.id,
          request.query,
        );
        response.json(reviewPageResponse(page));
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
