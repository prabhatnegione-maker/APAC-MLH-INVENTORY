export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type CustomFieldSlot = "customField1" | "customField2" | "customField3";

export const CUSTOM_FIELD_SLOTS: readonly CustomFieldSlot[] = ["customField1", "customField2", "customField3"];

export interface ShipStationAdvancedOptions {
  customField1?: string | null;
  customField2?: string | null;
  customField3?: string | null;
  [key: string]: unknown;
}

export interface ShipStationOrder {
  orderId: number;
  orderNumber: string;
  orderKey: string;
  orderStatus: string;
  orderDate?: string | null;
  createDate?: string | null;
  modifyDate?: string | null;
  shipByDate?: string | null;
  customerEmail?: string | null;
  internalNotes?: string | null;
  advancedOptions?: ShipStationAdvancedOptions | null;
  [key: string]: unknown;
}

export interface OhqEvent {
  id: string;
  name: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  timeZone: string | null;
  digital: boolean | null;
  url: string;
}
