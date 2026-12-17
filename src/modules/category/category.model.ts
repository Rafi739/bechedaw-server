import type { WithId } from "mongodb";

export type Category = {
  name: string;
  slug: string;
  description?: string | undefined;
  imageUrl?: string | undefined;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type CategoryRecord = WithId<Category>;
