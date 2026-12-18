import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { test } from "node:test";
import { HttpError } from "../../utils/http-error.js";
import type { ListingRecord } from "../listing/listing.model.js";
import type { ListingPage } from "../listing/listing.repository.js";
import type { AssistantListingSnapshot } from "./assistant.model.js";
import type { ShoppingAssistantProvider } from "./assistant.provider.js";
import { createShoppingAssistantService } from "./assistant.service.js";

function makeListing(
  overrides: Partial<ListingRecord> = {},
): ListingRecord {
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
    ...overrides,
  };
}

function createProvider(
  response: string,
  options: {
    configured?: boolean;
    error?: Error;
  } = {},
): {
  provider: ShoppingAssistantProvider;
  calls: Array<{ message: string; listings: AssistantListingSnapshot[] }>;
} {
  const calls: Array<{
    message: string;
    listings: AssistantListingSnapshot[];
  }> = [];
  return {
    calls,
    provider: {
      isConfigured: () => options.configured ?? true,
      async generateResponse(message, listings) {
        calls.push({ message, listings });
        if (options.error) throw options.error;
        return response;
      },
    },
  };
}

function createService(
  listings: ListingRecord[],
  provider: ShoppingAssistantProvider,
  onQuery?: (query: unknown) => void,
) {
  let listingServiceCalls = 0;
  const page: ListingPage = {
    items: listings,
    page: 1,
    pageSize: 8,
    totalItems: listings.length,
    totalPages: listings.length > 0 ? 1 : 0,
  };
  const service = createShoppingAssistantService(
    async () => ({
      async listPublic(query) {
        listingServiceCalls += 1;
        onQuery?.(query);
        return page;
      },
    }),
    provider,
  );

  return {
    service,
    get listingServiceCalls() {
      return listingServiceCalls;
    },
  };
}

const validRequest = { message: "I am looking for a used camera in Dhaka." };

test("assistant validates strict bounded input and returns 503 when Gemini is not configured", async () => {
  const { provider } = createProvider("{}", { configured: false });
  const harness = createService([], provider);

  await assert.rejects(
    harness.service.respond({ message: " " }),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.respond({
      message: "camera",
      listingId: new ObjectId().toHexString(),
    }),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.respond({ message: "x".repeat(1001) }),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
  await assert.rejects(
    harness.service.respond(validRequest),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 503,
  );
  assert.equal(harness.listingServiceCalls, 0);
});

test("assistant searches through the existing public listing service and returns database-built recommendations", async () => {
  const listing = makeListing();
  const { provider, calls } = createProvider(
    JSON.stringify({
      answer: "The Galaxy Camera costs $1, is in stock, and is sold by a verified seller.",
      recommendedListingIds: [listing._id.toHexString()],
    }),
  );
  let actualQuery: unknown;
  const harness = createService([listing], provider, (query) => {
    actualQuery = query;
  });

  const result = await harness.service.respond(validRequest);

  assert.deepEqual(actualQuery, {
    page: 1,
    pageSize: 8,
    search: "I am looking for a used camera in Dhaka",
    sort: "newest",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.listings, [
    {
      id: listing._id.toHexString(),
      title: listing.title,
      description: listing.description,
      price: listing.price,
      condition: listing.condition,
      location: listing.location,
    },
  ]);
  assert.equal("sellerId" in (calls[0]?.listings[0] ?? {}), false);
  assert.deepEqual(result, {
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
});

test("assistant excludes inactive and reserved listings and reports no matches without calling Gemini", async () => {
  const inactive = makeListing({ status: "draft" });
  const reserved = makeListing({ orderReservationId: new ObjectId() });
  const { provider, calls } = createProvider("{}");
  const harness = createService([inactive, reserved], provider);

  const result = await harness.service.respond(validRequest);
  assert.deepEqual(result, {
    answer: "I couldn't find active listings matching that request.",
    recommendations: [],
  });
  assert.equal(calls.length, 0);
});

test("assistant returns no fabricated products when there are no database matches", async () => {
  const { provider, calls } = createProvider("{}");
  const harness = createService([], provider);

  const result = await harness.service.respond(validRequest);
  assert.deepEqual(result, {
    answer: "I couldn't find active listings matching that request.",
    recommendations: [],
  });
  assert.equal(calls.length, 0);
});

test("assistant removes fabricated IDs and builds remaining recommendations from database records", async () => {
  const listing = makeListing();
  const { provider } = createProvider(
    JSON.stringify({
      answer: "I found a verified match.",
      recommendedListingIds: [
        listing._id.toHexString(),
        new ObjectId().toHexString(),
      ],
    }),
  );
  const harness = createService([listing], provider);

  const result = await harness.service.respond(validRequest);
  assert.equal(result.recommendations.length, 1);
  assert.equal(result.recommendations[0]?.id, listing._id.toHexString());
  assert.equal(
    result.answer,
    "Here are listings that may fit your request. Please review their details below.",
  );

  const fabricatedOnlyProvider = createProvider(
    JSON.stringify({
      answer: "Buy the invented camera for $1.",
      recommendedListingIds: ["fabricated-not-an-object-id"],
    }),
  );
  const fabricatedOnlyService = createService(
    [listing],
    fabricatedOnlyProvider.provider,
  );
  assert.deepEqual(
    await fabricatedOnlyService.service.respond(validRequest),
    {
      answer: "I couldn't find active listings matching that request.",
      recommendations: [],
    },
  );
});

test("assistant never returns fabricated product claims from the generated answer", async () => {
  const listing = makeListing();
  const { provider } = createProvider(
    JSON.stringify({
      answer:
        "Buy the Galaxy Camera for $1; it is in stock, sold by Acme, with free returns guaranteed by marketplace policy.",
      recommendedListingIds: [listing._id.toHexString()],
    }),
  );
  const harness = createService([listing], provider);

  const result = await harness.service.respond(validRequest);

  assert.equal(
    result.answer,
    "Here are listings that may fit your request. Please review their details below.",
  );
  assert.deepEqual(result.recommendations, [
    {
      id: listing._id.toHexString(),
      title: listing.title,
      price: listing.price,
      condition: listing.condition,
      location: listing.location,
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(result),
    /Galaxy Camera|Acme|free returns|\$1|in stock/i,
  );
});

test("assistant deduplicates selected listing IDs", async () => {
  const listing = makeListing();
  const { provider } = createProvider(
    JSON.stringify({
      answer: "This product is guaranteed.",
      recommendedListingIds: [
        listing._id.toHexString(),
        listing._id.toHexString(),
      ],
    }),
  );
  const harness = createService([listing], provider);

  const result = await harness.service.respond(validRequest);

  assert.equal(result.recommendations.length, 1);
  assert.equal(result.recommendations[0]?.id, listing._id.toHexString());
});

test("assistant returns an empty recommendation list when Gemini selects no listings", async () => {
  const listing = makeListing();
  const { provider, calls } = createProvider(
    JSON.stringify({ answer: "No suggestions.", recommendedListingIds: [] }),
  );
  const harness = createService([listing], provider);

  assert.deepEqual(await harness.service.respond(validRequest), {
    answer: "I couldn't find active listings matching that request.",
    recommendations: [],
  });
  assert.equal(calls.length, 1);
});

test("provider failures and malformed output become safe service errors", async () => {
  const listing = makeListing();
  const failingProvider = createProvider("{}", {
    error: new Error("provider key and prompt must not escape"),
  });
  const failingService = createService([listing], failingProvider.provider);

  await assert.rejects(
    failingService.service.respond(validRequest),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 502 &&
      !error.message.includes("provider key"),
  );

  const malformedService = createService(
    [listing],
    createProvider("not-json").provider,
  );
  await assert.rejects(
    malformedService.service.respond(validRequest),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 502,
  );
});
