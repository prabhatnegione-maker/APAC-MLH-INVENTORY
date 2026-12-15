import type { OhqClient } from "./ohq.ts";
import { parseOrderNote } from "./note.ts";
import type { OhqEvent, ShipStationOrder } from "./types.ts";

export type DateCheckStatus = "unchanged" | "changed" | "no_ohq_link" | "no_original_date" | "ohq_not_found" | "ohq_no_date" | "ohq_error";

export interface DateCheckResult {
  orderId: number;
  orderNumber: string;
  orderStatus: string;
  status: DateCheckStatus;
  changed: boolean;
  originalDate: string | null;
  ohqStartDate: string | null;
  ohqEventId: string | null;
  ohqEvent: OhqEvent | null;
  error?: string;
}

export async function checkOrderEventDate(order: ShipStationOrder, ohq: OhqClient): Promise<DateCheckResult> {
  const base = { orderId: order.orderId, orderNumber: order.orderNumber, orderStatus: order.orderStatus };
  const note = parseOrderNote(order.internalNotes);
  if (!note) {
    return { ...base, status: "no_ohq_link", changed: false, originalDate: null, ohqStartDate: null, ohqEventId: null, ohqEvent: null };
  }
  let event: OhqEvent | null;
  try {
    event = await ohq.getEvent(note.ohqEventId);
  } catch (error) {
    return { ...base, status: "ohq_error", changed: false, originalDate: note.originalDate, ohqStartDate: null, ohqEventId: note.ohqEventId, ohqEvent: null, error: (error as Error).message };
  }
  const result = { ...base, originalDate: note.originalDate, ohqEventId: note.ohqEventId, ohqEvent: event, ohqStartDate: event?.startDate ?? null };
  if (!event) return { ...result, status: "ohq_not_found", changed: false };
  if (!event.startDate) return { ...result, status: "ohq_no_date", changed: false };
  if (!note.originalDate) return { ...result, status: "no_original_date", changed: false };
  const changed = event.startDate !== note.originalDate;
  return { ...result, status: changed ? "changed" : "unchanged", changed };
}
