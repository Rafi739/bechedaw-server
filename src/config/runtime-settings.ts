import type { MongoClientOptions } from "mongodb";

export type NodeEnvironment = "development" | "test" | "production";

export function resolveHost(
  nodeEnvironment: NodeEnvironment,
  configuredHost: string | undefined,
): string {
  return (
    configuredHost ??
    (nodeEnvironment === "production" ? "0.0.0.0" : "127.0.0.1")
  );
}

export function createMongoClientOptions(
  nodeEnvironment: NodeEnvironment,
): MongoClientOptions {
  return {
    serverSelectionTimeoutMS: 5000,
    ...(nodeEnvironment === "production" ? { tls: true } : {}),
  };
}
