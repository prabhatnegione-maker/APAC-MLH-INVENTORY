import { CUSTOM_FIELD_SLOTS, type CustomFieldSlot, type ShipStationAdvancedOptions } from "./types.ts";

export const DATE_CHANGE_NOTE_PREFIX = "Event date updated to ";

export function formatLongDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC"
  });
}

export function formatShortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC"
  });
}

export function formatDateChangeNote(newDate: string, detectedOn: string): string {
  return `${DATE_CHANGE_NOTE_PREFIX}${formatLongDate(newDate)} on ${formatShortDate(detectedOn)} by organizer`;
}

export type CustomFieldPlan =
  | { action: "none"; reason: "unchanged" | "already_noted" }
  | { action: "write"; slot: CustomFieldSlot; value: string; replacesOwnNote: boolean }
  | { action: "clear"; slot: CustomFieldSlot }
  | { action: "blocked"; reason: "all_fields_in_use" };

export function findOwnNoteSlot(options: ShipStationAdvancedOptions | null | undefined): CustomFieldSlot | null {
  for (const slot of CUSTOM_FIELD_SLOTS) {
    if ((options?.[slot] ?? "").toString().trim().startsWith(DATE_CHANGE_NOTE_PREFIX)) return slot;
  }
  return null;
}

export function planCustomFieldWrite(
  options: ShipStationAdvancedOptions | null | undefined,
  check: { changed: boolean; newDate: string | null; today: string }
): CustomFieldPlan {
  const own = findOwnNoteSlot(options);
  if (!check.changed || !check.newDate) {
    return own ? { action: "clear", slot: own } : { action: "none", reason: "unchanged" };
  }
  if (own && (options?.[own] ?? "").toString().trim().startsWith(`${DATE_CHANGE_NOTE_PREFIX}${formatLongDate(check.newDate)} on `)) {
    return { action: "none", reason: "already_noted" };
  }
  const value = formatDateChangeNote(check.newDate, check.today);
  if (own) return { action: "write", slot: own, value, replacesOwnNote: true };
  const empty = CUSTOM_FIELD_SLOTS.find((slot) => (options?.[slot] ?? "").toString().trim() === "");
  if (!empty) return { action: "blocked", reason: "all_fields_in_use" };
  return { action: "write", slot: empty, value, replacesOwnNote: false };
}
