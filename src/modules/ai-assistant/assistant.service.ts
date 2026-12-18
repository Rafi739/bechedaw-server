import type { ListingService } from "../listing/listing.service.js";
import type { ListingRecord } from "../listing/listing.model.js";
import { HttpError } from "../../utils/http-error.js";
import type {
  AssistantListingSnapshot,
  ShoppingAssistantResponse,
} from "./assistant.model.js";
import {
  assistantModelResponseSchema,
  assistantRequestSchema,
} from "./assistant.validation.js";
import type { ShoppingAssistantProvider } from "./assistant.provider.js";

const MAX_LISTINGS = 8;
const NO_MATCHES_ANSWER =
  "I couldn't find active listings matching that request.";
const RECOMMENDATIONS_ANSWER =
  "Here are listings that may fit your request. Please review their details below.";

export type ListingSearchService = Pick<ListingService, "listPublic">;
export type ListingSearchServiceProvider = () => Promise<ListingSearchService>;

function searchPhrase(message: string): string {
  const terms = message.normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];
  return terms.slice(0, 12).join(" ").slice(0, 100).trim();
}

function isPublicListing(listing: ListingRecord): boolean {
  return listing.status === "active" && listing.orderReservationId === undefined;
}

function toSnapshot(listing: ListingRecord): AssistantListingSnapshot {
  return {
    id: listing._id.toHexString(),
    title: listing.title.slice(0, 200),
    description: listing.description.slice(0, 500),
    price: listing.price,
    condition: listing.condition,
    location: listing.location.slice(0, 160),
  };
}

function toRecommendation(
  listing: ListingRecord,
): ShoppingAssistantResponse["recommendations"][number] {
  return {
    id: listing._id.toHexString(),
    title: listing.title,
    price: listing.price,
    condition: listing.condition,
    location: listing.location,
  };
}

function providerFailure(): HttpError {
  return new HttpError(502, "Shopping assistant is temporarily unavailable");
}

export function createShoppingAssistantService(
  getListingService: ListingSearchServiceProvider,
  provider: ShoppingAssistantProvider,
) {
  return {
    async respond(input: unknown): Promise<ShoppingAssistantResponse> {
      const request = assistantRequestSchema.safeParse(input);
      if (!request.success) {
        throw new HttpError(400, "Invalid shopping assistant request");
      }

      if (!provider.isConfigured()) {
        throw new HttpError(503, "Shopping assistant is not configured");
      }

      const search = searchPhrase(request.data.message);
      if (!search) {
        return { answer: NO_MATCHES_ANSWER, recommendations: [] };
      }

      const page = await (
        await getListingService()
      ).listPublic({
        page: 1,
        pageSize: MAX_LISTINGS,
        search,
        sort: "newest",
      });
      const listings = page.items
        .filter(isPublicListing)
        .slice(0, MAX_LISTINGS);

      if (listings.length === 0) {
        return { answer: NO_MATCHES_ANSWER, recommendations: [] };
      }

      const snapshots = listings.map(toSnapshot);
      let rawResponse: string;
      try {
        rawResponse = await provider.generateResponse(
          request.data.message,
          snapshots,
        );
      } catch {
        throw providerFailure();
      }

      let decoded: unknown;
      try {
        decoded = JSON.parse(rawResponse);
      } catch {
        throw providerFailure();
      }

      const generated = assistantModelResponseSchema.safeParse(decoded);
      if (!generated.success) {
        throw providerFailure();
      }

      const listingById = new Map(
        listings.map((listing) => [listing._id.toHexString(), listing]),
      );
      const returnedIds = generated.data.recommendedListingIds;
      const recommendations = [
        ...new Set(returnedIds.filter((id) => listingById.has(id))),
      ]
        .map((id) => listingById.get(id))
        .filter((listing): listing is ListingRecord => listing !== undefined)
        .map(toRecommendation);

      if (recommendations.length === 0) {
        return { answer: NO_MATCHES_ANSWER, recommendations: [] };
      }

      return {
        answer: RECOMMENDATIONS_ANSWER,
        recommendations,
      };
    },
  };
}

export type ShoppingAssistantService = ReturnType<
  typeof createShoppingAssistantService
>;

let shoppingAssistantServicePromise:
  | Promise<ShoppingAssistantService>
  | undefined;

async function initializeShoppingAssistantService(): Promise<ShoppingAssistantService> {
  const [{ env }, { getListingService }, { createGeminiAssistantProvider }] =
    await Promise.all([
      import("../../config/env.js"),
      import("../listing/listing.service.js"),
      import("./assistant.provider.js"),
    ]);

  return createShoppingAssistantService(
    getListingService,
    createGeminiAssistantProvider(env.GEMINI_API_KEY, env.GEMINI_MODEL),
  );
}

export function getShoppingAssistantService(): Promise<ShoppingAssistantService> {
  if (!shoppingAssistantServicePromise) {
    shoppingAssistantServicePromise =
      initializeShoppingAssistantService().catch((error: unknown) => {
        shoppingAssistantServicePromise = undefined;
        throw error;
      });
  }

  return shoppingAssistantServicePromise;
}
