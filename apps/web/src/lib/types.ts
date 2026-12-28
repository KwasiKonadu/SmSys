export interface User {
  id: string;
  fullName: string;
  email: string;
  status: "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
}

export interface Session {
  user: User;
  /** Sent as X-CSRF-Token on state-changing requests. */
  csrfToken: string;
}

export interface AccessSummary {
  platform: {
    roles: { key: string; name: string }[];
    permissions: string[];
  };
  schools: {
    school: { id: string; slug: string; name: string; status: SchoolStatus };
    membershipId: string;
    roles: { key: string; name: string }[];
    permissions: string[];
    emailVerificationRequired: boolean;
  }[];
}

export type SchoolStatus = "APPROVED" | "SETUP_IN_PROGRESS" | "OPERATIONAL" | "SUSPENDED";
export type RegistrationStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "IN_REVIEW"
  | "RETURNED"
  | "APPROVED"
  | "REJECTED";
/** A registration's status until it is approved, then its school's status. */
export type Stage = Exclude<RegistrationStatus, "APPROVED"> | SchoolStatus;

export interface Identifier {
  id: string;
  scheme: string;
  label: string;
  value: string;
  status: "UNVERIFIED" | "VERIFIED" | "REJECTED";
  note: string | null;
  verifiedAt: string | null;
  verifiedBy?: string | null;
}

export interface RegistrationDocument {
  id: string;
  type: string;
  typeLabel: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByUserId: string;
  uploadedBy?: string | null;
  reviewStatus: "PENDING" | "ACCEPTED" | "REJECTED";
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedBy?: string | null;
  removedAt: string | null;
}

export interface Submission {
  number: number;
  submittedAt: string;
  outcome: "PENDING" | "RETURNED" | "APPROVED" | "REJECTED";
  decidedAt: string | null;
  decisionReason: string | null;
}

export interface Registration {
  id: string;
  status: RegistrationStatus;
  editable: boolean;
  createdByPlatform: boolean;
  name: string | null;
  schoolType: string | null;
  ownershipType: string | null;
  countryCode: string;
  yearEstablished: number | null;
  estimatedEnrolment: number | null;
  website: string | null;
  region: string | null;
  district: string | null;
  town: string | null;
  addressLine: string | null;
  digitalAddress: string | null;
  schoolEmail: string | null;
  schoolPhone: string | null;
  registrantName: string | null;
  registrantEmail: string | null;
  registrantPhone: string | null;
  registrantRole: string | null;
  adminName: string | null;
  adminEmail: string | null;
  adminPhone: string | null;
  noIdentifierReason: string | null;
  identifiers: Identifier[];
  documents: RegistrationDocument[];
  requirements: { type: string; label: string; uploaded: boolean; accepted: boolean }[];
  /** What is still needed before it can be submitted. */
  missing: string[];
  submittedAt: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  schoolId: string | null;
  submissions: Submission[];
  createdAt: string;
}

export interface RegistrationSummary {
  id: string;
  name: string | null;
  status: RegistrationStatus;
  countryCode: string;
  schoolType: string | null;
  createdAt: string;
  submittedAt: string | null;
  decisionReason: string | null;
  school: { id: string; status: SchoolStatus } | null;
}

export interface SetupItem {
  key: string;
  label: string;
  complete: boolean;
  /** Required items must be complete before the school can become operational. */
  required: boolean;
  detail?: string;
}

export interface SetupChecklist {
  complete: boolean;
  items: SetupItem[];
}

export interface PlatformRegistration extends Registration {
  registrantAccount: { id: string; fullName: string; email: string } | null;
  reviewer: { id: string; fullName: string | null } | null;
  approvalBlockers: string[] | null;
  possibleDuplicates: { id: string; name: string | null; status: string; because: string[] }[];
  school:
    | null
    | {
        id: string;
        name: string;
        slug: string;
        status: SchoolStatus;
        statusReason: string | null;
        statusChangedAt: string;
        statusBeforeSuspension: SchoolStatus | null;
        primaryAdministrator: { id: string; fullName: string; email: string } | null;
        pendingInvitation: { email: string; fullName: string; expiresAt: string } | null;
        setup: SetupChecklist;
      };
}

export interface PlatformList {
  page: number;
  pageSize: number;
  total: number;
  items: {
    id: string;
    name: string | null;
    status: RegistrationStatus;
    stage: Stage;
    countryCode: string;
    schoolType: string | null;
    region: string | null;
    district: string | null;
    registrantName: string | null;
    submittedAt: string | null;
    createdAt: string;
    createdByPlatform: boolean;
    schoolId: string | null;
  }[];
}

export interface Dashboard {
  registrations: Record<"draft" | "submitted" | "inReview" | "returned" | "rejected" | "approved", number>;
  schools: Record<"total" | "approved" | "setupInProgress" | "operational" | "suspended", number>;
  attention: {
    awaitingReview: number;
    oldestWaiting: { id: string; name: string | null; submittedAt: string } | null;
    documentsAwaitingReview: number;
    schoolsWithoutAdministrator: number;
    invitationsPending: number;
    invitationsExpired: number;
  };
  last30Days: { submissions: number; approvals: number; rejections: number };
  recentActivity: {
    id: string;
    type: string;
    occurredAt: string;
    actor: string | null;
    registrationId: string | null;
    schoolName: string | null;
  }[];
}

export interface HistoryEvent {
  id: string;
  type: string;
  occurredAt: string;
  metadata: Record<string, unknown> | null;
  actor: { id: string; fullName: string } | null;
  subject: { id: string; fullName: string } | null;
}

export interface Appointment {
  state: "active" | "invited";
  email: string;
  fullName: string;
  invitationToken?: string;
  invitationExpiresAt?: string;
}

// --- A school's own configuration -------------------------------------------

export interface SchoolOverview {
  id: string;
  name: string;
  status: SchoolStatus;
  statusChangedAt: string;
  /** The school's time zone and the date it is there now. */
  timeZone: string;
  today: string;
  branding: { shortName: string | null; primaryColor: string | null; logoVersion: string | null };
  setup: SetupChecklist;
}

export interface SchoolSettings {
  platform: { registeredName: string; status: SchoolStatus; schoolType: string | null; ownershipType: string | null };
  profile: {
    shortName: string | null;
    motto: string | null;
    officialEmail: string | null;
    officialPhone: string | null;
    website: string | null;
    countryCode: string;
    region: string | null;
    district: string | null;
    town: string | null;
    addressLine: string | null;
    digitalAddress: string | null;
    timeZone: string;
    currencyCode: string;
    locale: string;
    dateFormat: string;
    weekStartsOn: number;
    workingDays: number[];
    usesAcademicPeriods: boolean;
    allowOverlappingYears: boolean;
    yearNaming: "SPAN" | "START" | "CUSTOM";
    primaryColor: string | null;
    logo: { contentType: string; sizeBytes: number; updatedAt: string } | null;
    confirmedAt: string | null;
    updatedAt: string;
  };
  missing: { field: string; label: string }[];
  complete: boolean;
  options: { dateFormats: string[] };
}

export type AcademicYearStatus = "DRAFT" | "UPCOMING" | "ACTIVE" | "COMPLETED" | "ARCHIVED";

export interface AcademicPeriod {
  id: string;
  academicYearId: string;
  name: string;
  startDate: string;
  endDate: string;
  updatedAt: string;
}

export interface AcademicYear {
  id: string;
  name: string;
  status: AcademicYearStatus;
  startDate: string;
  endDate: string;
  locked: boolean;
  periodCount: number;
  updatedAt: string;
  periods?: AcademicPeriod[];
}

export interface AcademicYears {
  settings: { usesAcademicPeriods: boolean; allowOverlappingYears: boolean; yearNaming: "SPAN" | "START" | "CUSTOM" };
  years: AcademicYear[];
}

export interface StructureKind {
  id: string;
  name: string;
  pluralName: string;
  rank: number;
  yearScoped: boolean;
}

export interface StructureUnit {
  id: string;
  kindId: string;
  academicYearId: string | null;
  name: string;
  code: string | null;
  sortOrder: number;
  status: "ACTIVE" | "ARCHIVED";
  parentIds: string[];
  childCount: number;
  offeringCount: number;
  locked: boolean;
  updatedAt: string;
}

export interface Structure {
  kinds: StructureKind[];
  units: StructureUnit[];
  years: { id: string; name: string; status: AcademicYearStatus }[];
}

export interface Subject {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  categoryId: string | null;
  status: "ACTIVE" | "INACTIVE";
  updatedAt: string;
  offerings: {
    id: string;
    unitId: string;
    requirement: "COMPULSORY" | "ELECTIVE";
    unitName: string;
    kindName: string;
    academicYear: string | null;
    locked: boolean;
  }[];
}

export interface Subjects {
  categories: { id: string; name: string; subjectCount: number }[];
  subjects: Subject[];
}

export interface ConfigurationEvent {
  id: string;
  type: string;
  occurredAt: string;
  metadata: Record<string, unknown> | null;
  actor: { id: string; fullName: string } | null;
}

// --- Staff ---------------------------------------------------------------

export type StaffStatus = "ACTIVE" | "INACTIVE" | "LEFT" | "ARCHIVED";
export type StaffType = "TEACHING" | "NON_TEACHING";

export interface StaffListItem {
  id: string;
  staffNumber: string | null;
  firstName: string;
  otherNames: string | null;
  lastName: string;
  name: string;
  gender: "FEMALE" | "MALE" | "OTHER" | null;
  email: string | null;
  phone: string | null;
  staffType: StaffType;
  status: StaffStatus;
  dateJoined: string | null;
  hasAccount: boolean;
  hasPhoto: boolean;
  designation: { id: string; name: string } | null;
  departments: { id: string; name: string }[];
  updatedAt: string;
}

export interface StaffPage {
  items: StaffListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StaffProfile {
  id: string;
  name: string;
  staffNumber: string | null;
  firstName: string;
  otherNames: string | null;
  lastName: string;
  gender: "FEMALE" | "MALE" | "OTHER" | null;
  dateOfBirth: string | null;
  email: string | null;
  phone: string | null;
  addressLine: string | null;
  town: string | null;
  region: string | null;
  nationality: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  staffType: StaffType;
  designationId: string | null;
  designation: { id: string; name: string } | null;
  dateJoined: string | null;
  dateLeft: string | null;
  status: StaffStatus;
  extra: Record<string, string>;
  departments: { id: string; name: string; status: string }[];
  headOf: { id: string; name: string }[];
  photo: { contentType: string; sizeBytes: number; updatedAt: string } | null;
  account: { userId: string; fullName: string; email: string; userStatus: string; membershipStatus: string; linkedAt: string | null } | null;
  openAssignments: number;
  documentCount: number;
  updatedAt: string;
}

export interface StaffDepartment {
  id: string;
  name: string;
  description: string | null;
  status: "ACTIVE" | "INACTIVE";
  memberCount: number;
  head: { id: string; name: string } | null;
  updatedAt: string;
}
export interface StaffDesignation {
  id: string;
  name: string;
  status: "ACTIVE" | "INACTIVE";
  staffCount: number;
  updatedAt: string;
}
export interface StaffDepartments {
  departments: StaffDepartment[];
  designations: StaffDesignation[];
}

export interface StaffDocument {
  id: string;
  category: string;
  title: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  issuedOn: string | null;
  expiresOn: string | null;
  expired: boolean;
  uploadedAt: string;
  removedAt: string | null;
}

export interface TeachingAssignment {
  id: string;
  staffId: string;
  staffName: string;
  academicYearId: string;
  academicYear: string;
  yearStatus: string;
  unitId: string;
  unitName: string;
  kindName: string;
  offeringId: string | null;
  subject: { id: string; name: string; code: string | null } | null;
  requirement: "COMPULSORY" | "ELECTIVE" | null;
  kind: "unit" | "subject";
  startedOn: string;
  endedOn: string | null;
  open: boolean;
  note: string | null;
  updatedAt: string;
}

export interface Teacher {
  assignmentId: string;
  staffId: string;
  name: string;
  open: boolean;
  startedOn: string;
  endedOn: string | null;
}
export interface TeachingView {
  year: { id: string; name: string; status: string };
  units: {
    unitId: string;
    name: string;
    kind: string;
    status: string;
    classTeachers: Teacher[];
    offerings: { offeringId: string; subject: { id: string; name: string; code: string | null }; requirement: string; teachers: Teacher[] }[];
  }[];
  subjects: {
    subjectId: string;
    name: string;
    code: string | null;
    offerings: { offeringId: string; unitId: string; unitName: string; requirement: string; teachers: Teacher[] }[];
  }[];
}

export interface StaffSummary {
  byStatus: { status: StaffStatus; count: number }[];
  byType: { staffType: StaffType; count: number }[];
  byDesignation: { id: string | null; name: string; count: number }[];
  byDepartment: { id: string; name: string; status: string; count: number; teaching: number; nonTeaching: number }[];
  documentsExpiringSoon: number;
  expiryWarningDays: number;
  teaching: null | {
    teachers: number;
    openAssignments: number;
    offeringsWithoutTeacher: number;
    load: { staffId: string; name: string; classes: number; subjects: number; offerings: number }[];
  };
}

// --- Students ---

export type StudentStatus = "DRAFT" | "ACTIVE" | "INACTIVE" | "GRADUATED" | "WITHDRAWN" | "TRANSFERRED" | "ARCHIVED";
export type EnrollmentStatus = "ACTIVE" | "PROMOTED" | "REPEATED" | "GRADUATED" | "WITHDRAWN" | "TRANSFERRED";
export type ProgressionOutcome = "PROMOTE" | "REPEAT" | "TRANSFER" | "WITHDRAW" | "GRADUATE";

export interface StudentListItem {
  id: string;
  admissionNumber: string | null;
  status: StudentStatus;
  name: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  gender: "FEMALE" | "MALE" | "OTHER" | null;
  dateOfBirth: string | null;
  email: string | null;
  phone: string | null;
  town: string | null;
  registeredOn: string | null;
  hasPhoto: boolean;
  enrollments: { id: string; academicYear: { id: string; name: string }; unit: { id: string; name: string } }[];
  updatedAt: string;
}

export interface StudentPage {
  items: StudentListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Suspension { id: string; reason: string; startsOn: string; endsOn: string | null; liftedAt: string | null; state: "CURRENT" | "UPCOMING" | "ENDED" | "LIFTED"; createdAt: string }

export interface StudentProfile {
  id: string;
  personId: string;
  name: string;
  admissionNumber: string | null;
  status: StudentStatus;
  firstName: string;
  otherNames: string | null;
  lastName: string;
  displayName: string | null;
  gender: "FEMALE" | "MALE" | "OTHER" | null;
  dateOfBirth: string | null;
  nationality: string | null;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
  addressLine: string | null;
  town: string | null;
  region: string | null;
  postalAddress: string | null;
  occupation: string | null;
  registeredOn: string | null;
  previousSchool: string | null;
  previousSchoolNotes: string | null;
  transferInfo: string | null;
  extra: Record<string, string>;
  photo: { contentType: string; sizeBytes: number; updatedAt: string } | null;
  currentEnrollments: { id: string; enrolledOn: string; academicYear: { id: string; name: string }; unit: { id: string; name: string } }[];
  guardianCount: number;
  documentCount: number;
  enrollmentCount: number;
  archivedAt: string | null;
  updatedAt: string;
}

export interface GuardianPerson {
  id: string;
  name: string;
  firstName: string;
  otherNames: string | null;
  lastName: string;
  displayName: string | null;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
  addressLine: string | null;
  town: string | null;
  region: string | null;
  postalAddress: string | null;
  occupation: string | null;
}

export interface StudentGuardian {
  id: string;
  studentId: string;
  student: { id: string; name: string; admissionNumber: string | null; status: StudentStatus };
  person: GuardianPerson;
  relationshipType: "PARENT" | "GUARDIAN" | "OTHER";
  relationshipLabel: string | null;
  isPrimaryContact: boolean;
  isEmergencyContact: boolean;
  hasFinancialResponsibility: boolean;
  canCollectStudent: boolean;
  hasEducationalResponsibility: boolean;
  startedOn: string;
  endedOn: string | null;
  note: string | null;
  updatedAt: string;
}

export interface GuardianSearchResult extends GuardianPerson {
  studentCount: number;
}

export interface StudentEnrollment {
  id: string;
  studentId: string;
  student: { id: string; name: string; admissionNumber: string | null; status: StudentStatus };
  academicYear: { id: string; name: string; status: string };
  unit: { id: string; name: string; code: string | null };
  status: EnrollmentStatus;
  enrolledOn: string;
  endedOn: string | null;
  rollNumber: string | null;
  placementNote: string | null;
  updatedAt: string;
}

export interface EnrollmentHistory {
  enrollments: StudentEnrollment[];
  transitions: { id: string; kind: string; performedAt: string; note: string | null; batchId: string | null; fromYear: string | null; toYear: string | null; fromUnit: string | null; toUnit: string | null; performedBy: string }[];
}

export interface ProgressionPreview {
  sourceYear: { id: string; name: string; status: string };
  targetYear: { id: string; name: string; status: string } | null;
  targetUnits: { id: string; name: string; code: string | null; kind: string }[];
  students: {
    enrollmentId: string;
    studentId: string;
    name: string;
    admissionNumber: string | null;
    rollNumber: string | null;
    unit: { id: string; name: string };
    blocked: string | null;
    proposed: { outcome: ProgressionOutcome | null; targetUnitId: string | null };
  }[];
}

export interface ProgressionBatchSummary {
  id: string;
  studentCount: number;
  performedAt: string;
  performedBy: string | null;
  note: string | null;
  sourceYear: { id: string; name: string };
  sourceUnit: { id: string; name: string } | null;
  targetYear: { id: string; name: string } | null;
}

export interface ProgressionBatch extends Omit<ProgressionBatchSummary, "performedBy"> {
  performedBy: string;
  transitions: { id: string; outcome: string; note: string | null; studentId: string; student: string; admissionNumber: string | null; fromUnit: string | null; toUnit: string | null }[];
}

export interface StudentSummary {
  years: { id: string; name: string; status: string }[];
  year: { id: string; name: string; status: string } | null;
  byStatus: { status: StudentStatus; count: number }[];
  activeByGender: Record<string, number>;
  activeWithoutGuardian: number;
  activeWithoutPrimaryContact: number;
  documentsExpiringSoon: { id: string; title: string; category: string; expiresOn: string; studentId: string; student: string }[];
  expiryWarningDays: number;
  placement: { byUnit: { unitId: string; unit: string; count: number }[]; byOutcome: { status: EnrollmentStatus; count: number }[]; activeStudentsNotEnrolled: number } | null;
}
export type StudentDocument = StaffDocument;

// --- Student fees ---

export type PaymentStatus = "UNPAID" | "PARTIALLY_PAID" | "PAID" | "REVERSED" | "SUPERSEDED";

export interface FeeConfiguration {
  id: string; name: string; description: string | null; amount: string; currency: string; status: "ACTIVE" | "INACTIVE";
  academicYear: { id: string; name: string; status: string };
  units: { id: string; name: string; kind: string | null; sortOrder: number }[];
  assignmentCount: number; createdAt: string; updatedAt: string;
}

export interface PaymentMethod { id: string; name: string; status: "ACTIVE" | "INACTIVE"; sortOrder: number }

export interface FeeAssignment {
  id: string; student: { id: string; name: string; admissionNumber: string | null }; enrollment: { id: string; status: string };
  academicYear: { id: string; name: string }; unit: { id: string; name: string }; feeConfigurationId: string | null; description: string;
  amount: string; currency: string; paid: string; reversed: string; balance: string; status: PaymentStatus; assignedOn: string; supersededAt: string | null;
}

export interface FeePaymentLine {
  replaces: { paymentId: string; receiptNumber: string | null } | null;
  replacedBy: { paymentId: string; receiptNumber: string | null } | null;
  id: string; amount: string; currency: string; paidOn: string; method: string; reference: string | null; payerName: string | null; notes: string | null;
  recordedBy: string; recordedAt: string; receipt: { id: string; number: string } | null;
  reversal: { reason: string; reversedBy: string; reversedAt: string } | null;
}

export interface FeeAssignmentDetail extends FeeAssignment {
  payments: FeePaymentLine[];
  correction: { reason: string; correctedAt: string; correctedBy: string | null; replacementId: string | null } | null;
  replacementFor: { reason: string; correctedAt: string; correctedBy: string | null; assignmentId: string } | null;
}

export interface StudentFees {
  enrollments: { id: string; status: string; academicYear: { id: string; name: string }; unit: { id: string; name: string }; fee: FeeAssignment | null; earlierFees: FeeAssignment[] }[];
  totals: { currency: string; assigned: string; paid: string; balance: string }[];
}

export interface FeePayment {
  id: string; amount: string; currency: string; paidOn: string; method: string; reference: string | null; payerName: string | null; notes: string | null;
  recordedBy: string; recordedAt: string; status: "VALID" | "REVERSED"; receipt: { id: string; number: string } | null;
  reversal: { reason: string; reversedBy: string; reversedAt: string } | null;
  assignment: { id: string; description: string; academicYear: string; class: string };
  student: { id: string; name: string; admissionNumber: string | null };
}

export interface FeeReceipt {
  id: string; number: string; paymentId: string; school: { name: string; email: string | null; phone: string | null; address: string | null };
  student: { name: string; admissionNumber: string | null }; academicYear: string; class: string; feeDescription: string; amount: string; currency: string;
  method: string; paidOn: string; reference: string | null; payerName: string | null; balanceAfter: string; issuedBy: string; issuedAt: string;
  status: "VALID" | "REVERSED"; reversal: { reason: string; reversedBy: string; reversedAt: string } | null;
}

export interface FeeGroupTotals { key: string; label: string; currency: string; fees: number; assigned: string; collected: string; reversed: string; outstanding: string; unpaid: number; partiallyPaid: number; fullyPaid: number }
export interface FeeSummary { totals: FeeGroupTotals[]; byYear: FeeGroupTotals[]; byGroup: FeeGroupTotals[]; byUnit: FeeGroupTotals[]; reversedPaymentCount: number }
export interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }

// --- Attendance ---

export type AttendanceCounts = "PRESENT" | "ABSENT" | "EXCLUDED";
export type RegisterState = "DRAFT" | "INCOMPLETE" | "SUBMITTED" | "REOPENED";

export interface AttendanceStatusDef { id: string; name: string; description: string | null; countsAs: AttendanceCounts; active: boolean; sortOrder: number }
export interface AttendanceSettingsView {
  mode: "DAILY" | "SESSION";
  workingDays: number[];
  statuses: AttendanceStatusDef[];
  sessions: { id: string; name: string; active: boolean; sortOrder: number }[];
  closures: { id: string; date: string; reason: string }[];
}
export interface AttendanceFigures { eligible: number; marked: number; unmarked: number; present: number; absent: number; excluded: number }
export interface RegisterListItem {
  id: string; date: string; status: "DRAFT" | "SUBMITTED" | "REOPENED"; state: RegisterState; session: string | null;
  academicYear: { id: string; name: string }; unit: { id: string; name: string }; submittedAt: string | null; reopenCount: number; counts: AttendanceFigures;
}
export interface RegisterEntry {
  enrollmentId: string;
  student: { id: string; name: string; admissionNumber: string | null; rollNumber: string | null };
  status: { id: string; name: string; countsAs: AttendanceCounts } | null;
  remark: string | null; recordedBy: string | null; recordedAt: string | null;
}
export interface RegisterView {
  id: string; date: string; status: "DRAFT" | "SUBMITTED" | "REOPENED"; state: RegisterState;
  academicYear: { id: string; name: string; status: string }; unit: { id: string; name: string }; session: string | null; sessionId: string | null;
  responsible: { id: string; name: string } | null; createdBy: string | null; createdAt: string; submittedBy: string | null; submittedAt: string | null; reopenCount: number;
  reopenings: { reason: string; reopenedAt: string }[]; counts: AttendanceFigures; entries: RegisterEntry[];
}
export interface AttendanceCorrectionView {
  id: string; studentId: string; student: string; previous: string | null; previousRemark: string | null; next: string | null; newRemark: string | null; reason: string; correctedBy: string | null; correctedAt: string;
}
export interface AttendanceRow extends AttendanceFigures { key: string; label: string; registers: number; percentage: string | null }
export interface AttendanceSummary {
  by: string; rows: AttendanceRow[]; totals: AttendanceFigures & { registers: number; percentage: string | null };
  byStatus: { name: string; countsAs: AttendanceCounts; count: number }[]; openRegisters: number;
}
export interface RepeatedAbsence { studentId: string; name: string; admissionNumber: string | null; absent: number; lastAbsent: string; classes: string }
export interface OpenRegisterRow { id: string; date: string; status: string; session: string | null; unit: string; academicYear: string; eligible: number; marked: number; unmarked: number }
export interface StudentAttendance {
  summary: (AttendanceFigures & { academicYearId: string; academicYear: string; percentage: string | null })[];
  truncated: boolean;
  items: {
    date: string; registerId: string; session: string | null; academicYear: { id: string; name: string }; unit: { id: string; name: string };
    status: string | null; countsAs: AttendanceCounts | null; remark: string | null; registerStatus: string;
    corrections: { previous: string | null; next: string | null; reason: string; correctedAt: string; correctedBy: string | null }[];
  }[];
}

// --- Examinations ---

export type ExamStatus = "DRAFT" | "ACTIVE" | "CLOSED";
export type AbsentPolicy = "ZERO" | "EXCLUDE" | "INCOMPLETE";
export type ResultStatus = "INCOMPLETE" | "CALCULATED" | "UNDER_REVIEW" | "APPROVED" | "FINALIZED";
export type ScoreState = "ENTERED" | "ABSENT" | "EXEMPT";
interface Named { id: string; name: string }

export interface ExamListItem {
  id: string; name: string; status: ExamStatus; academicYear: Named; academicPeriod: Named | null; gradingSystem: Named | null;
  startsOn: string; endsOn: string; componentCount: number; unitCount: number;
}
export interface ExamComponentView { id: string; name: string; category: Named | null; maxScore: string; weight: string; sortOrder: number; subjects: Named[] }
export interface ExamView {
  id: string; name: string; description: string | null; status: ExamStatus; academicYear: Named; academicPeriod: Named | null; gradingSystem: Named | null;
  startsOn: string; endsOn: string; absentPolicy: AbsentPolicy; units: Named[]; subjects: Named[]; components: ExamComponentView[]; problems: string[];
}
export interface GradeBandView { label: string; description: string | null; minScore: string; maxScore: string; gradePoints: string | null; remark: string | null }
export interface GradingVersionView { id: string; version: number; note: string | null; createdAt: string; bands: GradeBandView[] }
export interface ExamTypeView { id: string; name: string; absentPolicy: AbsentPolicy; components: { name: string; maxScore: string; weight: string }[] }
export interface GradingSystemView { id: string; name: string; description: string | null; active: boolean; standard: boolean; examinationCount: number; current: GradingVersionView | null; versions: GradingVersionView[] }

export interface ExamSheetItem {
  unit: Named; subject: Named; students: number; components: number; expected: number; recorded: number; scored: number; absent: number; exempt: number;
  notEntered: number; results: Partial<Record<ResultStatus, number>>; stale: number;
}
export interface ScoreCell { state: ScoreState; score: string | null }
export interface ScoreSheetView {
  examination: { id: string; name: string; status: ExamStatus; absentPolicy: AbsentPolicy }; unit: Named; subject: Named; editable: boolean;
  /** The subject's teacher works the sheet (enter, calculate, send for review); the class teacher oversees it (approve, finalize, send back, correct). */
  roles: { work: boolean; oversee: boolean };
  components: { id: string; name: string; maxScore: string; weight: string }[];
  students: { enrollmentId: string; studentId: string; name: string; admissionNumber: string | null; rollNumber: string | null; scores: Record<string, ScoreCell | null>; result: { id: string; status: ResultStatus; stale: boolean; total: string | null; grade: string | null; reasons: string[] } | null }[];
}
export interface ResultRowView {
  id: string; enrollmentId: string; studentId: string; name: string; admissionNumber: string | null; status: ResultStatus; stale: boolean; total: string | null; grade: string | null;
  gradeDescription: string | null; gradePoints: string | null; reasons: string[]; correctionCount: number; calculatedBy: string | null; reviewedBy: string | null; approvedBy: string | null; finalizedBy: string | null;
}
export interface ResultBatchView { counts: Partial<Record<ResultStatus, number>>; problems: string[]; stale: number; results: ResultRowView[]; summary?: Record<string, number> }
export interface ExamBreakdownLine { name: string; maxScore: string; weight: string; state: ScoreState; score: string | null; treatment: string; contribution: string | null }
export interface ExamHistoryItem {
  id: string; examination: { id: string; name: string; startsOn: string }; academicYear: Named | null; academicPeriod: Named | null; unit: Named; subject: Named; status: ResultStatus; stale: boolean;
  total: string | null; grade: string | null; gradeDescription: string | null; gradePoints: string | null; remark: string | null; components: ExamBreakdownLine[]; reasons: string[];
  reviewedBy: string | null; approvedBy: string | null; finalizedBy: string | null; finalizedAt: string | null; correctionCount: number;
  corrections: { component: string; previous: string | null; next: string | null; previousTotal: string | null; previousGrade: string | null; newTotal: string | null; newGrade: string | null; reason: string; correctedBy: string | null; correctedAt: string }[];
}
export interface ExamOverall {
  /** Place in the class among those with a recorded overall result; null until this one is final. */
  position: { rank: number; of: number } | null;
  examinationId: string; examination: string; academicYear: string; unit: string; subjects: number; complete: boolean; missingSubjects: number; total: string | null; grade: string | null;
  gradeDescription: string | null; gradePoints: string | null; remark: string | null; gradingVersion: number | null; correctionCount: number; status: ResultStatus;
  /** RECORDED: kept at finalization. SUBJECT_RESULTS: finalized earlier, read with the one version its subject results used. UNKNOWN: finalized earlier, no single version, so no grade. CURRENT: not final, read with the latest version. */
  gradingBasis: "RECORDED" | "SUBJECT_RESULTS" | "UNKNOWN" | "CURRENT";
}
export interface ExamReportRow {
  id: string; status: ResultStatus; stale: boolean; total: string | null; grade: string | null; studentId: string; name: string; admissionNumber: string | null; examination: string; examinationId: string;
  academicYear: string; academicPeriod: string | null; unit: string; subject: string; correctionCount: number;
}
export interface ExamSummaryRow {
  examinationId: string; examination: string; unitId: string; unit: string; subjectId: string; subject: string; results: number; incomplete: number; calculated: number;
  underReview: number; approved: number; finalized: number; average: string | null; highest: string | null; lowest: string | null;
}
export interface ExamMissingItem extends ExamSheetItem { examination: string; examinationId: string; examStatus: ExamStatus }

export interface PlatformSchools {
  stats: { total: number; active: number; inactive: number; newThisMonth: number };
  awaitingReview: number;
  page: number;
  pageSize: number;
  total: number;
  items: {
    id: string;
    name: string;
    slug: string;
    status: SchoolStatus;
    createdAt: string;
    registrationId: string | null;
    phone: string | null;
    administrator: { name: string | null; email: string | null; accepted: boolean };
  }[];
}

/** What a school's sign-in page may show before anyone signs in. */
export interface PublicSchool {
  slug: string;
  name: string;
  shortName: string | null;
  primaryColor: string | null;
  logoVersion: string | null;
}

export interface StudentSubjects {
  enrollments: {
    id: string;
    status: EnrollmentStatus;
    academicYear: { id: string; name: string; status: AcademicYearStatus };
    unit: { id: string; name: string };
    periods: { id: string; name: string }[];
    subjects: { id: string; name: string; code: string | null; category: string | null; requirement: "COMPULSORY" | "ELECTIVE"; taken: boolean }[];
  }[];
}
