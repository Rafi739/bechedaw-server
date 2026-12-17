import type { RequestHandler } from "express";
import type { ListingService } from "./listing.service.js";

export type ListingServiceProvider = () => Promise<ListingService>;

export function createListingController(
  getService: ListingServiceProvider,
) {
  return {
    listPublic: (async (request, response, next) => {
      try {
        const page = await (await getService()).listPublic(request.query);
        response.json({
          items: page.items,
          pagination: {
            page: page.page,
            pageSize: page.pageSize,
            totalItems: page.totalItems,
            totalPages: page.totalPages,
          },
        });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    getPublicById: (async (request, response, next) => {
      try {
        const listing = await (await getService()).getPublicById(
          request.params.id,
        );
        response.json({ item: listing });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    create: (async (request, response, next) => {
      try {
        const listing = await (await getService()).create(
          request.body,
          request.auth,
        );
        response.status(201).json({ item: listing });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    update: (async (request, response, next) => {
      try {
        const listing = await (await getService()).update(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: listing });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    delete: (async (request, response, next) => {
      try {
        await (await getService()).delete(request.params.id, request.auth);
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
