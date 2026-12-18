import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { errorHandler } from "../../middlewares/error-handler.js";
import type { ListingRecord } from "../listing/listing.model.js";
import type { ListingPage } from "../listing/listing.repository.js";
import type { ShoppingAssistantProvider } from "./assistant.provider.js";
import { createShoppingAssistantRouter } from "./assistant.routes.js";
import { createShoppingAssistantService } from "./assistant.service.js";

function makeListing(): ListingRecord {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: new ObjectId(),
    sellerId: "private-seller-id",
    title: "Used camera",
    slug: "used-camera",
    description: "A camera in good condition.",
    categoryId: new ObjectId("64b64c2f0f7a4f2c8a9b1234"),
    price: 250,
    condition: "good",
    images: ["https://images.example.test/camera.jpg"],
    location: "Dhaka",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
}

function createService(
  provider: ShoppingAssistantProvider,
  listings: ListingRecord[],
) {
  const page: ListingPage = {
    items: listings,
    page: 1,
    pageSize: 8,
    totalItems: listings.length,
    totalPages: listings.length === 0 ? 0 : 1,
  };
  return createShoppingAssistantService(
    async () => ({
      async listPublic() {
        return page;
      },
    }),
    provider,
  );
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function withAssistantServer(
  service: ReturnType<typeof createService>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.post("/api/unrelated", (_request, response) => {
    response.sendStatus(204);
  });
  app.use(
    "/api/ai/assistant",
    createShoppingAssistantRouter(async () => service),
  );
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await closeServer(server);
  }
}

function makeProvider(
  options: { configured?: boolean; output?: string; error?: Error } = {},
): ShoppingAssistantProvider {
  return {
    isConfigured: () => options.configured ?? true,
    async generateResponse() {
      if (options.error) throw options.error;
      return (
        options.output ??
        JSON.stringify({
          answer: "I found a matching camera.",
          recommendedListingIds: [],
        })
      );
    },
  };
}

test("assistant endpoint returns consistent recommendations and rejects invalid input", async () => {
  const listing = makeListing();
  const service = createService(
    makeProvider({
      output: JSON.stringify({
        answer: "Here is a verified option.",
        recommendedListingIds: [listing._id.toHexString()],
      }),
    }),
    [listing],
  );

  await withAssistantServer(service, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "used camera Dhaka" }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      answer:
        "Here are listings that may fit your request. Please review their details below.",
      recommendations: [
        {
          id: listing._id.toHexString(),
          title: listing.title,
          price: listing.price,
          condition: listing.condition,
          location: listing.location,
        },
      ],
    });

    const invalidResponse = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "camera", price: 1 }),
    });
    assert.equal(invalidResponse.status, 400);
  });
});

test("assistant endpoint reports missing configuration and hides provider details", async () => {
  const listing = makeListing();
  const missingKeyService = createService(
    makeProvider({ configured: false }),
    [listing],
  );
  await withAssistantServer(missingKeyService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "camera" }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: { message: "Internal server error" },
    });
  });
});

test("assistant rate limit returns 429 without limiting unrelated routes", async () => {
  const listing = makeListing();
  const service = createService(
    makeProvider({
      output: JSON.stringify({
        answer: "The camera is guaranteed to be in stock.",
        recommendedListingIds: [listing._id.toHexString()],
      }),
    }),
    [listing],
  );

  await withAssistantServer(service, async (baseUrl) => {
    for (let requestNumber = 1; requestNumber <= 20; requestNumber += 1) {
      const response = await fetch(`${baseUrl}/api/ai/assistant`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "camera" }),
      });
      assert.equal(response.status, 200);
    }

    const limitedResponse = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "camera" }),
    });
    assert.equal(limitedResponse.status, 429);
    assert.deepEqual(await limitedResponse.json(), {
      error: {
        message: "Too many shopping assistant requests. Please try again later.",
      },
    });

    const unrelatedResponse = await fetch(`${baseUrl}/api/unrelated`, {
      method: "POST",
    });
    assert.equal(unrelatedResponse.status, 204);
  });
});

test("assistant endpoint hides provider failures", async () => {
  const listing = makeListing();
  const failedProviderService = createService(
    makeProvider({ error: new Error("sensitive provider details and key") }),
    [listing],
  );
  await withAssistantServer(failedProviderService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "camera" }),
    });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), {
      error: { message: "Internal server error" },
    });
  });
});
