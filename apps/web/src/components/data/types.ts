export interface ImportField {
  key: string;
  label: string;
  type: string;
  required: boolean;
  values?: string[];
  mappable: boolean;
}
export interface ImportTypeInfo {
  type: string;
  label: string;
  modes: string[];
  extraFields: boolean;
  allowed: boolean;
  fields: ImportField[];
}
export interface Mapping {
  fields: Record<string, string>;
  values?: Record<string, Record<string, string>>;
  extra?: string[];
}
export interface ImportView {
  id: string;
  type: string;
  label: string;
  status: string;
  fileName: string;
  format: string;
  encoding: string | null;
  headers: string[];
  mode: string;
  options: { dateFormat?: "DMY" | "MDY"; submitRegisters?: boolean };
  mapping: Mapping;
  mappingProblems: string[];
  revision: number;
  summary: Record<string, number>;
  totalRows: number;
  processedRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  error: string | null;
  uploadedBy: string | null;
  uploadedAt: string;
  approvedBy: string | null;
  purged: boolean;
  history?: { from: string | null; to: string; by: string | null; note: string | null; at: string }[];
}
export interface ImportRow {
  number: number;
  status: string;
  action: string | null;
  result: string | null;
  decision: { action: string } | null;
  messages: { text: string; candidates?: { id: string; label: string }[] }[];
  values: Record<string, string>;
  corrected: string[];
}
export interface Template {
  id: string;
  type: string;
  name: string;
  stale: boolean;
  mapping: Mapping;
  updatedAt: string;
}
export interface ExportView {
  id: string;
  kind: string;
  label: string;
  format: string;
  status: string;
  sizeBytes: number | null;
  records: number | null;
  error: string | null;
  requestedBy: string | null;
  requestedAt: string;
  expiresAt: string | null;
}
export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const STATUS_LABELS: Record<string, string> = {
  UPLOADED: "Uploaded",
  MAPPING_REQUIRED: "Mapping required",
  VALIDATING: "Validating",
  READY_FOR_REVIEW: "Ready for review",
  VALIDATION_FAILED: "Validation failed",
  APPROVED: "Approved",
  PROCESSING: "Processing",
  COMPLETED: "Completed",
  COMPLETED_WITH_ERRORS: "Completed with errors",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
  QUEUED: "Waiting",
  READY: "Ready",
  EXPIRED: "Expired",
};
export const statusTone = (status: string) =>
  status === "COMPLETED" || status === "READY" || status === "READY_FOR_REVIEW"
    ? "good"
    : status === "FAILED" || status === "VALIDATION_FAILED"
      ? "bad"
      : status === "COMPLETED_WITH_ERRORS" || status === "MAPPING_REQUIRED"
        ? "warn"
        : "neutral";
export const MODE_LABELS: Record<string, string> = {
  CREATE_ONLY: "Create new records only",
  SAFE_UPDATE: "Create new records and update profile details",
  HISTORICAL: "Historical migration (past records as they were)",
};
/** States the server moves on by itself, so the page should keep asking. */
export const MOVING = ["VALIDATING", "APPROVED", "PROCESSING", "QUEUED"];
