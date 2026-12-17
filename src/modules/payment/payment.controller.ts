import type { RequestHandler } from "express";
import type { PaymentService } from "./payment.service.js";

export type PaymentServiceProvider = () => Promise<PaymentService>;

export function createPaymentController(getService: PaymentServiceProvider) {
  async function handleCallback(
    kind: "success" | "failure" | "cancel" | "ipn",
    input: unknown,
  ): Promise<{ status: string }> {
    return (await getService()).handleCallback(kind, input);
  }

  return {
    initialize: (async (request, response, next) => {
      try {
        const result = await (await getService()).initialize(
          request.body,
          request.auth,
        );
        response.status(201).json({ item: result });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    success: (async (request, response, next) => {
      try {
        const result = await handleCallback("success", request.body);
        response.status(200).json({ received: true, status: result.status });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    failure: (async (request, response, next) => {
      try {
        const result = await handleCallback("failure", request.body);
        response.status(200).json({ received: true, status: result.status });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    cancel: (async (request, response, next) => {
      try {
        const result = await handleCallback("cancel", request.body);
        response.status(200).json({ received: true, status: result.status });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,

    ipn: (async (request, response, next) => {
      try {
        const result = await handleCallback("ipn", request.body);
        response.status(200).json({ received: true, status: result.status });
      } catch (error) {
        next(error);
      }
    }) satisfies RequestHandler,
  };
}
