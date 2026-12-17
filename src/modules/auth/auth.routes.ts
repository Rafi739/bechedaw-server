import { toNodeHandler } from "better-auth/node";
import type { RequestHandler } from "express";
import { getAuth } from "./auth.js";

export const authRequestHandler: RequestHandler = (request, response, next) => {
  void getAuth()
    .then((auth) => toNodeHandler(auth)(request, response))
    .catch(next);
};
