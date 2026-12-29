export type Value = string | number | null;
export interface Column { key: string; label: string; type: string }
export interface ReportInfo {
  key: string; name: string; description: string; category: string; dateContext: string; required: string[]; columns: Column[];
  sensitive: boolean; canExport: boolean;
}
export interface FilterInfo { key: string; label: string; type: "choice" | "date" | "text" | "number"; options?: { value: string; label: string }[]; required?: boolean }
export interface ReportResult {
  /** Set by reports that search part of what matched at a time. */
  coverage: null | { complete: boolean; batch: number; batches: number; from: number; to: number; total: number; description: string };
  columns: Column[]; rows: (Record<string, Value> & { studentId?: string; staffId?: string; requestId?: string })[]; total: number; page: number; pageSize: number;
  sort: { column: string; direction: "asc" | "desc" }; summary: { label: string; value: Value }[]; notes: string[]; generatedAt: string;
}
export interface ReportFile { id: string; label: string; format: string; status: string; requestedAt: string; records: number | null; error: string | null }

export interface Dashboard {
  years: { id: string; name: string; status: string }[];
  selected: { id: string; name: string }[];
  date: string; timeZone: string;
  generatedAt: string;
  students: null | { byStatus: { status: string; n: number }[]; total: number; active: number; draft: number; currentEnrollments: number; withoutEnrollment: number; byUnit: { unit: string; year: string; enrollments: number }[]; recentAdmissions: { id: string; name: string; admissionNumber: string | null; registeredOn: string }[] };
  staff: null | { total: number; active: number; inactive: number; left: number; byDepartment: { department: string; active: number }[]; teachers: number; openAssignments: number; subjectsOffered: number; subjectsWithoutTeacher: number };
  fees: null | { totals: { currency: string; fees: number; assigned: string; paid: string; outstanding: string; unpaid: number; partiallyPaid: number; fullyPaid: number }[]; byMonth: { month: string; currency: string; paid: string }[]; recentPayments: null | { id: string; amount: string; currency: string; paidOn: string; method: string; reversed: boolean; studentId: string; student: string }[] };
  attendance: null | { trend: { date: string; present: number; absent: number; percentage: number | null }[]; registers: number; present: number; absent: number; notCounted: number; unmarked: number; percentage: string | null; draftRegisters: number; unsubmitted: { unit: string; registers: number; oldest: string }[]; ownClassesOnly: boolean };
  exams: null | { examinations: { status: string; count: number }[]; results: { results: number; incomplete: number; calculated: number; underReview: number; approved: number; finalized: number }; finalizedSummaries: null | { examination: string; students: number; average: string }[] };
  notifications: null | { unread: number | null; failedDeliveries: number | null };
  imports: null | { id: string; type: string; status: string; fileName: string; uploadedAt: string }[];
  exports: null | { id: string; kind: string; format: string; status: string; requestedAt: string }[];
}

export const words = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ");
export const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
