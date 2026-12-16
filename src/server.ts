import { createServer } from "node:http";
import type { Server } from "node:http";
import { app } from "./app.js";
import { closeDatabase, getDatabase } from "./config/database.js";
import { env } from "./config/env.js";

const server: Server = createServer(app);
let isShuttingDown = false;

function listen(): Promise<void> {
  return new Promise((resolve, reject) => {
    const handleError = (error: Error) => {
      server.off("listening", handleListening);
      reject(error);
    };
    const handleListening = () => {
      server.off("error", handleError);
      resolve();
    };

    server.once("error", handleError);
    server.once("listening", handleListening);
    server.listen(env.PORT, env.HOST);
  });
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.info(`Received ${signal}; shutting down.`);

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  } catch (error) {
    console.error("HTTP server shutdown failed.", error);
    process.exitCode = 1;
  }

  try {
    await closeDatabase();
  } catch (error) {
    console.error("MongoDB shutdown failed.", error);
    process.exitCode = 1;
  }
}

async function startServer(): Promise<void> {
  try {
    if (env.MONGODB_URI) {
      await getDatabase();
      console.info("MongoDB connection established.");
    }

    await listen();
    console.info(`Bechedaw API listening at http://${env.HOST}:${env.PORT}`);

    process.once("SIGINT", () => {
      void shutdown("SIGINT");
    });
    process.once("SIGTERM", () => {
      void shutdown("SIGTERM");
    });
  } catch (error) {
    console.error("Server startup failed.", error);

    try {
      await closeDatabase();
    } catch (closeError) {
      console.error("MongoDB cleanup after startup failure failed.", closeError);
    }

    process.exitCode = 1;
  }
}

void startServer();
