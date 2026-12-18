import type { RequestHandler } from "express";
import type { ShoppingAssistantService } from "./assistant.service.js";

export type ShoppingAssistantServiceProvider =
  () => Promise<ShoppingAssistantService>;

export function createShoppingAssistantController(
  getService: ShoppingAssistantServiceProvider,
) {
  return {
    respond: (async (request, response, next) => {
      try {
        const result = await (await getService()).respond(request.body);
        response.json(result);
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
