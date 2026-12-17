import type { ErrorRequestHandler } from "express";
import type { ApiErrorResponse } from "../types/api.js";
import { HttpError } from "../utils/http-error.js";

function getSafeErrorType(error: unknown): string {
  if (
    error instanceof Error &&
    /^(Mongo[A-Za-z]*Error|Error|TypeError|RangeError|SystemError)$/.test(
      error.name,
    )
  ) {
    return error.name;
  }

  return "UnknownError";
}

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  const statusCode = error instanceof HttpError ? error.statusCode : 500;
  const message =
    statusCode >= 500
      ? "Internal server error"
      : error instanceof Error
        ? error.message
        : "Request failed";

  if (statusCode >= 500) {
    console.error(`Request failed (${getSafeErrorType(error)}).`);
  }

  const payload: ApiErrorResponse = {
    error: { message },
  };

  response.status(statusCode).json(payload);
};
