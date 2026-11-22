// Points that lapse after a stretch without activity (Hyatt, Marriott, Hilton, IHG, Bilt, American:
// the programs with an inactivityRule) have an expiry date that moves forward with every activity:
// for an active account it never arrives. Until the first
// reminder would fire, the popup says "持续有效" instead of counting down to that date, and a
// capture doesn't report the date moving later.

import { daysBetween } from './dates.js';

// The earliest reminder, in days before expiry (180 by default).
export const firstReminderDays = (settings) =>
  Math.max(...(settings?.reminderDays?.length ? settings.reminderDays : [180]));

// True for an activity-based expiry that is further away than the earliest reminder. The date may
// be one the site shows (American) or one inferred from the last activity (Hyatt).
export function expiryIsFar(program, points, today, settings) {
  if (!program?.inactivityRule || !points?.expiresAt || !today) return false;
  return daysBetween(today, points.expiresAt) > firstReminderDays(settings);
}
