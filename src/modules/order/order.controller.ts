import type { RequestHandler } from "express";
import type { OrderPage } from "./order.repository.js";
import type { OrderService } from "./order.service.js";

export type OrderServiceProvider = () => Promise<OrderService>;

function orderPageResponse(page: OrderPage) {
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

export function createOrderController(getService: OrderServiceProvider) {
  return {
    create: (async (request, response, next) => {
      try {
        const order = await (await getService()).create(
          request.body,
          request.auth,
        );
        response.status(201).json({ item: order });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    listMine: (async (request, response, next) => {
      try {
        const page = await (await getService()).listMine(
          request.query,
          request.auth,
        );
        response.json(orderPageResponse(page));
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    getById: (async (request, response, next) => {
      try {
        const order = await (await getService()).getById(
          request.params.id,
          request.auth,
        );
        response.json({ item: order });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    listSeller: (async (request, response, next) => {
      try {
        const page = await (await getService()).listSeller(
          request.query,
          request.auth,
        );
        response.json(orderPageResponse(page));
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    confirm: (async (request, response, next) => {
      try {
        const order = await (await getService()).confirm(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: order });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    reject: (async (request, response, next) => {
      try {
        const order = await (await getService()).reject(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: order });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    cancel: (async (request, response, next) => {
      try {
        const order = await (await getService()).cancel(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: order });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    deliver: (async (request, response, next) => {
      try {
        const order = await (await getService()).deliver(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ item: order });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
