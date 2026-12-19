import { definePermissions } from '../permission-catalog.js';

// A person's own notifications, preferences and push subscriptions need no school permission: they are theirs.
export const NotificationPermissions = definePermissions({
  READ: { key: 'school.notifications.read', description: 'View notification settings, rules and templates' },
  CONFIG_MANAGE: { key: 'school.notifications.config.manage', description: 'Manage notification recipient groups' },
  TEMPLATES_MANAGE: { key: 'school.notifications.templates.manage', description: 'Manage notification templates' },
  RULES_MANAGE: { key: 'school.notifications.rules.manage', description: 'Choose which events notify whom' },
  HISTORY_READ: { key: 'school.notifications.history.read', description: 'View notification activity and delivery history' },
  RETRY: { key: 'school.notifications.retry', description: 'Retry or cancel deliveries' },
  PREFERENCES_MANAGE: { key: 'school.notifications.preferences.manage', description: 'Record email and SMS preferences for guardians, students and staff' },
});
