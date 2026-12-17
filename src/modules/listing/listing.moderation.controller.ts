import type { RequestHandler } from "express";
import { listingPageResponse, type ListingServiceProvider } from "./listing.controller.js";

export function createListingModerationController(
  getService: ListingServiceProvider,
) {
  return {
    list: (async (request, response, next) => {
      try {
        const page = await (await getService()).listModerationQueue(
          request.query,
          request.auth,
        );
        response.json(listingPageResponse(page));
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    getById: (async (request, response, next) => {
      try {
        const listing = await (await getService()).getModerationDetail(
          request.params.id,
          request.auth,
        );
        response.json({ item: listing });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    approve: (async (request, response, next) => {
      try {
        const listing = await (await getService()).approveModeration(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: listing });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    reject: (async (request, response, next) => {
      try {
        const listing = await (await getService()).rejectModeration(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: listing });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
