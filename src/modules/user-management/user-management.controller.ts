import type { RequestHandler } from "express";
import type { UserManagementService } from "./user-management.service.js";

export type UserManagementServiceProvider = () => Promise<UserManagementService>;

export function createUserManagementController(
  getService: UserManagementServiceProvider,
) {
  return {
    list: (async (request, response, next) => {
      try {
        const page = await (await getService()).list(
          request.query,
          request.auth,
        );
        response.json({
          items: page.items,
          pagination: page.pagination,
        });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    getById: (async (request, response, next) => {
      try {
        const user = await (await getService()).getById(
          request.params.id,
          request.auth,
        );
        response.json({ user });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    updateRole: (async (request, response, next) => {
      try {
        const user = await (await getService()).updateRole(
          request.params.id,
          request.body,
          request.auth,
        );
        response.json({ user });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
