import { MongoClient, type Db } from "mongodb";
import { env } from "./env.js";
import { createMongoClientOptions } from "./runtime-settings.js";

let client: MongoClient | undefined;
let databasePromise: Promise<Db> | undefined;

export function getDatabase(): Promise<Db> {
  if (!env.MONGODB_URI) {
    return Promise.reject(
      new Error("MONGODB_URI must be configured before accessing MongoDB."),
    );
  }

  if (databasePromise) {
    return databasePromise;
  }

  const nextClient = new MongoClient(
    env.MONGODB_URI,
    createMongoClientOptions(env.NODE_ENV),
  );
  client = nextClient;
  databasePromise = nextClient
    .connect()
    .then(async () => {
      const database = nextClient.db(env.MONGODB_DB_NAME);
      await database.command({ ping: 1 });
      return database;
    })
    .catch(async (error: unknown) => {
      client = undefined;
      databasePromise = undefined;
      await nextClient.close();
      throw error;
    });

  return databasePromise;
}

export async function closeDatabase(): Promise<void> {
  const connectedClient = client;
  client = undefined;
  databasePromise = undefined;

  if (connectedClient) {
    await connectedClient.close();
  }
}
