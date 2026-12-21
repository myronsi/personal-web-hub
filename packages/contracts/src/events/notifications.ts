import { z } from 'zod';
import { GlobalIdSchema } from '../global-id.js';
import { defineEvent } from './define.js';

export const AlertLevelSchema = z.enum(['info', 'warning', 'critical', 'emergency']);
export const DeliveryChannelSchema = z.enum(['feed', 'push', 'sse', 'email']);

// The document names these `notification.delivered` and `reminder.fired`; they follow the
// subject rule <service>.<entity>.<action> here, with the service prefix (ADR 030).
export const notificationsNotificationDelivered = defineEvent(
  'notifications.notification.delivered',
  1,
  z.strictObject({
    notificationId: GlobalIdSchema,
    channel: DeliveryChannelSchema,
    level: AlertLevelSchema,
    deviceId: z.string().min(1).max(128).optional(),
  }),
  'A notification was delivered to a channel.',
);

export const notificationsReminderFired = defineEvent(
  'notifications.reminder.fired',
  1,
  z.strictObject({
    reminderId: GlobalIdSchema,
    /** The object the reminder is about, e.g. a task record. */
    subject: GlobalIdSchema.optional(),
    firedAt: z.iso.datetime({ offset: true }),
  }),
  'A reminder became due and was handed to delivery.',
);

export const notificationsEvents = [
  notificationsNotificationDelivered,
  notificationsReminderFired,
] as const;
