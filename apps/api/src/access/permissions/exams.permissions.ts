import { definePermissions } from '../permission-catalog.js';

export const ExamPermissions = definePermissions({
  READ: { key: 'school.exams.read', description: 'View examinations, assessment structures and grading systems' },
  MANAGE: { key: 'school.exams.manage', description: 'Configure examinations, assessment categories and components' },
  GRADING_MANAGE: { key: 'school.exams.grading.manage', description: 'Set up grades and exam types' },
  SCORES_ENTER: { key: 'school.exams.scores.enter', description: 'Enter and edit examination scores' },
  RESULTS_REVIEW: { key: 'school.exams.results.review', description: 'Calculate and review results' },
  RESULTS_APPROVE: { key: 'school.exams.results.approve', description: 'Approve reviewed results' },
  RESULTS_FINALIZE: { key: 'school.exams.results.finalize', description: 'Finalize approved results' },
  RESULTS_CORRECT: { key: 'school.exams.results.correct', description: 'Correct finalized results, with a reason' },
  HISTORY_READ: { key: 'school.exams.history.read', description: "View a student's examination results" },
  REPORTS_READ: { key: 'school.exams.reports.read', description: 'View result reports' },
  EXPORT: { key: 'school.exams.export', description: 'Export results' },
  SCOPE_ALL: { key: 'school.exams.scope.all', description: 'Work with every class and subject, not only those one teaches' },
});
