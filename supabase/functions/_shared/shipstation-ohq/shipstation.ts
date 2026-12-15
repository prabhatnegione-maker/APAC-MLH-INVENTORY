import type { FetchLike, ShipStationOrder } from "./types.ts";

export interface ShipStationClientOptions {
  apiKey: string;
  apiSecret: string;
  baseUrl?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  /** Epoch ms. The client never waits for ShipStation's rate limit past this moment: it fails the call
   *  instead (a 429 with nothing left to wait for), so a server function can answer before it is cut off. */
  deadline?: number;
  now?: () => number;
}

export interface ListOrdersParams {
  orderStatus?: string;
  orderNumber?: string;
  modifyDateStart?: string | Date;
  modifyDateEnd?: string | Date;
  createDateStart?: string | Date;
  createDateEnd?: string | Date;
  storeId?: number;
  pageSize?: number;
  sortBy?: "OrderDate" | "ModifyDate" | "CreateDate";
  sortDir?: "ASC" | "DESC";
}

interface OrdersPage {
  orders: ShipStationOrder[];
  total: number;
  page: number;
  pages: number;
}

export class ShipStationError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "ShipStationError";
    this.status = status;
    this.body = body;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function toShipStationDateTime(value: string | Date): string {
  if (typeof value === "string") return value;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    }).formatToParts(value).map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export class ShipStationClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly auth: string;
  private readonly deadline: number;
  private readonly now: () => number;

  constructor(options: ShipStationClientOptions) {
    if (!options.apiKey || !options.apiSecret) throw new Error("ShipStation apiKey and apiSecret are required");
    this.baseUrl = (options.baseUrl ?? "https://ssapi.shipstation.com").replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? 3;
    this.deadline = options.deadline ?? Infinity;
    this.now = options.now ?? Date.now;
    this.auth = "Basic " + btoa(`${options.apiKey}:${options.apiSecret}`);
  }

  async *listOrders(params: ListOrdersParams = {}): AsyncGenerator<ShipStationOrder> {
    let page = 1;
    for (;;) {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        query.set(key, value instanceof Date ? toShipStationDateTime(value) : String(value));
      }
      if (!query.has("pageSize")) query.set("pageSize", "500");
      query.set("page", String(page));
      const data = await this.request<OrdersPage>("GET", `/orders?${query.toString()}`);
      for (const order of data.orders ?? []) yield order;
      if (!data.pages || page >= data.pages) return;
      page += 1;
    }
  }

  async getOrder(orderId: number | string): Promise<ShipStationOrder> {
    return this.request<ShipStationOrder>("GET", `/orders/${encodeURIComponent(String(orderId))}`);
  }

  async upsertOrder(order: ShipStationOrder): Promise<ShipStationOrder> {
    if (!order.orderKey) throw new Error("upsertOrder needs the order's orderKey so ShipStation updates instead of creating");
    return this.request<ShipStationOrder>("POST", "/orders/createorder", order);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      const res = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers: { Authorization: this.auth, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
      if (res.status === 429 && attempt < this.maxRetries) {
        const wait = resetMs(res) ?? 60_000;
        if (this.now() + wait > this.deadline) {
          throw new ShipStationError("ShipStation is busy (rate limit). Try again in a minute.", 429, "");
        }
        await this.sleep(wait);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new ShipStationError(`ShipStation ${method} ${path.split("?")[0]} failed with ${res.status}`, res.status, text);
      const remaining = Number(res.headers.get("X-Rate-Limit-Remaining"));
      if (Number.isFinite(remaining) && res.headers.has("X-Rate-Limit-Remaining") && remaining <= 2) {
        const wait = resetMs(res) ?? 60_000;
        // Past the deadline there is no next call to slow down for, so don't wait.
        if (this.now() + wait <= this.deadline) await this.sleep(wait);
      }
      return (text ? JSON.parse(text) : {}) as T;
    }
  }
}

function resetMs(res: Response): number | undefined {
  const seconds = Number(res.headers.get("X-Rate-Limit-Reset"));
  return Number.isFinite(seconds) && res.headers.has("X-Rate-Limit-Reset") ? (seconds + 1) * 1000 : undefined;
}
