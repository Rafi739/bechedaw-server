import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { errorHandler } from "./middlewares/error-handler.js";
import { notFoundHandler } from "./middlewares/not-found.js";
import { authRequestHandler } from "./modules/auth/auth.routes.js";
import { apiRouter } from "./routes/index.js";

export const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(
  cors({
    origin: env.CORS_ORIGINS,
    credentials: true,
  }),
);
app.all("/api/auth", authRequestHandler);
app.all("/api/auth/*path", authRequestHandler);
app.use(express.json({ limit: "1mb" }));
app.use("/api", apiRouter);
app.use(notFoundHandler);
app.use(errorHandler);
