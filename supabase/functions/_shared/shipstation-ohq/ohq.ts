import type { FetchLike, OhqEvent } from "./types.ts";

export interface OhqClientOptions {
  baseUrl?: string;
  fetch?: FetchLike;
  cacheTtlMs?: number;
  now?: () => number;
}

export class OhqError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "OhqError";
    this.status = status;
  }
}

export class OhqClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, { at: number; event: Promise<OhqEvent | null> }>();

  constructor(options: OhqClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://organize.mlh.com").replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
    this.now = options.now ?? Date.now;
  }

  getEvent(id: string | number): Promise<OhqEvent | null> {
    const key = String(id);
    if (!/^\d+$/.test(key)) return Promise.reject(new Error(`Invalid OHQ event id: ${key}`));
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < this.cacheTtlMs) return hit.event;
    const event = this.fetchEvent(key);
    this.cache.set(key, { at: this.now(), event });
    event.catch(() => this.cache.delete(key));
    return event;
  }

  private async fetchEvent(id: string): Promise<OhqEvent | null> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/v2/events/${id}`, { headers: { Accept: "application/json" } });
    if (res.status === 404) return null;
    if (!res.ok) throw new OhqError(`OHQ event ${id} lookup failed with ${res.status}`, res.status);
    const body = (await res.json()) as { data?: { id?: string; attributes?: Record<string, unknown> } };
    const a = body.data?.attributes ?? {};
    const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
    return {
      id,
      name: str(a.name) ?? "",
      status: str(a.status) ?? "",
      startDate: str(a.startDate),
      endDate: str(a.endDate),
      startTime: str(a.startTime),
      endTime: str(a.endTime),
      timeZone: str(a.timeZone),
      digital: typeof a.digital === "boolean" ? a.digital : null,
      url: `${this.baseUrl}/events/${id}`
    };
  }
}
