import { DOCUMENT_TYPES, IDENTIFIER_SCHEMES } from './registration-catalogue.js';
import type { RegistrationRecord } from './registrations.service.js';

const iso = (d: Date | null) => d?.toISOString() ?? null;

export interface SubmissionSummary {
  number: number;
  submittedAt: Date;
  outcome: string;
  decidedAt: Date | null;
  decisionReason: string | null;
}

/** The registration as the registrant (or an editor on their behalf) sees it. */
export function registrationView(
  r: RegistrationRecord,
  extra: {
    submissions: SubmissionSummary[];
    requirements: { type: string; label: string; uploaded: boolean; accepted: boolean }[];
    missing: string[];
    editable: boolean;
    showRemovedDocuments?: boolean;
  },
) {
  return {
    id: r.id,
    status: r.status,
    editable: extra.editable,
    createdByPlatform: r.createdByPlatform,
    name: r.name,
    schoolType: r.schoolType,
    ownershipType: r.ownershipType,
    countryCode: r.countryCode,
    yearEstablished: r.yearEstablished,
    estimatedEnrolment: r.estimatedEnrolment,
    website: r.website,
    region: r.region,
    district: r.district,
    town: r.town,
    addressLine: r.addressLine,
    digitalAddress: r.digitalAddress,
    schoolEmail: r.schoolEmail,
    schoolPhone: r.schoolPhone,
    registrantName: r.registrantName,
    registrantEmail: r.registrantEmail,
    registrantPhone: r.registrantPhone,
    registrantRole: r.registrantRole,
    adminName: r.adminName,
    adminEmail: r.adminEmail,
    adminPhone: r.adminPhone,
    noIdentifierReason: r.noIdentifierReason,
    identifiers: r.identifiers.map((i) => ({
      id: i.id,
      scheme: i.scheme,
      label: IDENTIFIER_SCHEMES[i.scheme]?.label ?? i.scheme,
      value: i.value,
      status: i.status,
      note: i.note,
      verifiedAt: iso(i.verifiedAt),
    })),
    documents: r.documents
      .filter((d) => extra.showRemovedDocuments || !d.removedAt)
      .map((d) => ({
        id: d.id,
        type: d.type,
        typeLabel: DOCUMENT_TYPES[d.type as keyof typeof DOCUMENT_TYPES] ?? d.type,
        fileName: d.fileName,
        contentType: d.contentType,
        sizeBytes: d.sizeBytes,
        uploadedAt: iso(d.uploadedAt),
        uploadedByUserId: d.uploadedByUserId,
        reviewStatus: d.reviewStatus,
        reviewNote: d.reviewNote,
        reviewedAt: iso(d.reviewedAt),
        reviewedByUserId: d.reviewedByUserId,
        removedAt: iso(d.removedAt),
      })),
    requirements: extra.requirements,
    missing: extra.missing,
    submittedAt: iso(r.submittedAt),
    decidedAt: iso(r.decidedAt),
    decisionReason: r.decisionReason,
    schoolId: r.schoolId,
    submissions: extra.submissions.map((s) => ({
      number: s.number,
      submittedAt: iso(s.submittedAt),
      outcome: s.outcome,
      decidedAt: iso(s.decidedAt),
      decisionReason: s.decisionReason,
    })),
    createdAt: iso(r.createdAt),
  };
}
