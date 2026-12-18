export type AssistantListingSnapshot = {
  id: string;
  title: string;
  description: string;
  price: number;
  condition: string;
  location: string;
};

export type RecommendedListing = {
  id: string;
  title: string;
  price: number;
  condition: string;
  location: string;
};

export type ShoppingAssistantResponse = {
  answer: string;
  recommendations: RecommendedListing[];
};
