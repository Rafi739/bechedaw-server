import type { RequestHandler } from "express";
import type { CategoryService } from "./category.service.js";

export type CategoryServiceProvider = () => Promise<CategoryService>;

export function createCategoryController(getService: CategoryServiceProvider) {
  return {
    listActive: (async (request, response, next) => {
      try {
        const items = await (await getService()).listActive(request.query);
        response.json({ items });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    create: (async (request, response, next) => {
      try {
        const item = await (await getService()).create(
          request.body,
          request.auth,
        );
        response.status(201).json({ item });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    update: (async (request, response, next) => {
      try {
        const item = await (await getService()).update(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item });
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
