import type { RequestHandler } from "express";
import { HttpError } from "../../utils/http-error.js";
import {
  sellerApplicationApprovalBodySchema,
  sellerApplicationRejectionBodySchema,
} from "./seller-application.validation.js";
import { type SellerApplicationService } from "./seller-application.service.js";

export type SellerApplicationServiceProvider =
  () => Promise<SellerApplicationService>;

export function createSellerApplicationController(
  getService: SellerApplicationServiceProvider,
) {
  return {
    submit: (async (request, response, next) => {
      try {
        const id = await (await getService()).submit(
          request.auth,
          request.body,
        );
        response.status(201).json({ id });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    mine: (async (request, response, next) => {
      try {
        const items = await (await getService()).mine(request.auth);
        response.json({ items });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    list: (async (request, response, next) => {
      try {
        const page = await (await getService()).list(
          request.query,
          request.auth,
        );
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

    getById: (async (request, response, next) => {
      try {
        const item = await (await getService()).getById(
          request.params.id,
          request.auth,
        );
        response.json({ item });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    approve: (async (request, response, next) => {
      try {
        const body = sellerApplicationApprovalBodySchema.safeParse(
          request.body ?? {},
        );
        if (!body.success) {
          throw new HttpError(400, "Invalid seller application approval input");
        }

        const item = await (await getService()).approve(
          { applicationId: request.params.id },
          request.auth,
        );
        response.json({ item });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    reject: (async (request, response, next) => {
      try {
        const body = sellerApplicationRejectionBodySchema.safeParse(
          request.body,
        );
        if (!body.success) {
          throw new HttpError(400, "Invalid seller application rejection input");
        }

        const item = await (await getService()).reject(
          { applicationId: request.params.id, ...body.data },
          request.auth,
        );
        response.json({ item });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
