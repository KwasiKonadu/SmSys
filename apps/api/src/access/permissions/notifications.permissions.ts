import { definePermissions } from '../permission-catalog.js';

// A person's own notifications and push subscriptions need no school permission: they are theirs.
export const NotificationPermissions = definePermissions({
  READ: { key: 'school.notifications.read', description: 'View the messaging overview and the school notices received' },
  HISTORY_READ: { key: 'school.notifications.history.read', description: 'View the messages sent and whether they arrived' },
  RETRY: { key: 'school.notifications.retry', description: 'Retry or cancel deliveries' },
});
