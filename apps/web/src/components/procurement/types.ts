export type RecordStatus = "ACTIVE" | "INACTIVE";

export interface CatalogueCategory {
  id: string;
  name: string;
  status: RecordStatus;
  itemCount: number;
  updatedAt: string;
}

export interface CatalogueItem {
  id: string;
  name: string;
  description: string | null;
  unit: string;
  status: RecordStatus;
  category: { id: string; name: string; status: RecordStatus } | null;
  image: { updatedAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogueItemDetail extends CatalogueItem {
  createdBy: string | null;
  updatedBy: string | null;
}

export const RECORD_STATUS: Record<RecordStatus, string> = { ACTIVE: "Active", INACTIVE: "Inactive" };

/** Where an item's picture is read; the time it was stored makes a new picture a new address. */
export const imageUrl = (schoolId: string, item: CatalogueItem) =>
  `/api/schools/${schoolId}/procurement/items/${item.id}/image?v=${encodeURIComponent(item.image!.updatedAt)}`;
