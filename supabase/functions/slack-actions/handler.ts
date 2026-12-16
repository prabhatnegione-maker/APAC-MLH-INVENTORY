// Slack's "Interactivity" request URL for the APAC Inventory Slack app: the Mark as ordered / Undo buttons
// in the weekly low-stock message. Every request must carry Slack's signature (SLACK_SIGNING_SECRET), made
// in the last 5 minutes, or nothing happens. Runs with the service role; the database records the Slack
// person's name with the order. Then the message is updated in place through Slack's response_url.

import { updateItemBlock } from "../_shared/shipstation-ohq/low-stock.ts";

// deno-lint-ignore no-explicit-any
type Client = any;
export interface ActionDeps {
  service: () => Client;
  signingSecret: string;
  respond?: (url: string, payload: unknown) => Promise<Response>;   // POST to Slack's response_url
  nowSeconds?: () => number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESPONSE_URL = /^https:\/\/hooks\.slack\.com\//;
const enc = new TextEncoder();

async function hmacHex(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}
function sameText(a: string, b: string) {   // constant-time compare
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Slack's request signing: v0=HMAC-SHA256(secret, "v0:{timestamp}:{raw body}"), timestamp within 5 minutes. */
export async function slackSignatureOk(secret: string, timestamp: string | null, signature: string | null, body: string, nowSeconds: number) {
  if (!secret || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false;
  return sameText(`v0=${await hmacHex(secret, `v0:${timestamp}:${body}`)}`, signature);
}

const ok = () => new Response("", { status: 200 });

export async function handleAction(req: Request, deps: ActionDeps): Promise<Response> {
  if (req.method !== "POST") return new Response("Use POST.", { status: 405 });
  if (!deps.signingSecret) return new Response("Slack isn't set up yet (SLACK_SIGNING_SECRET).", { status: 503 });
  const raw = await req.text();
  const now = deps.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
  if (!(await slackSignatureOk(deps.signingSecret, req.headers.get("x-slack-request-timestamp"), req.headers.get("x-slack-signature"), raw, now))) {
    return new Response("Bad signature.", { status: 401 });
  }
  // deno-lint-ignore no-explicit-any
  let payload: any;
  try { payload = JSON.parse(new URLSearchParams(raw).get("payload") || ""); } catch { return new Response("Bad request.", { status: 400 }); }
  if (payload?.type !== "block_actions") return ok();
  const action = payload.actions?.[0];
  const itemId = String(action?.value || "");
  if (!["mark_ordered", "undo_ordered"].includes(action?.action_id) || !UUID.test(itemId)) return ok();

  const userId = String(payload.user?.id || "");
  const name = String(payload.user?.name || payload.user?.username || userId || "someone").slice(0, 80);
  const who = `${name} (Slack)`;
  const mention = /^[A-Z0-9]+$/.test(userId) ? `<@${userId}>` : name;
  const respond = deps.respond ?? ((url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const responseUrl = String(payload.response_url || "");
  const reply = async (body: unknown) => { if (RESPONSE_URL.test(responseUrl)) await respond(responseUrl, body); };
  const db = deps.service();

  try {
    let blocks = Array.isArray(payload.message?.blocks) ? payload.message.blocks : [];
    if (action.action_id === "mark_ordered") {
      const { data, error } = await db.rpc("mark_item_ordered", { p_item_id: itemId, p_by: who });
      if (error) throw new Error(error.message);
      const by = data?.status === "already" ? String(data.ordered_by) : mention;
      blocks = updateItemBlock(blocks, itemId, { ordered: true, who: by, at: String(data?.ordered_at || new Date().toISOString()) });
    } else {
      const { error } = await db.rpc("clear_item_ordered", { p_item_id: itemId, p_by: who });
      if (error) throw new Error(error.message);
      blocks = updateItemBlock(blocks, itemId, { ordered: false });
    }
    await reply({ replace_original: true, text: payload.message?.text || "Low stock this week", blocks });
  } catch (e) {
    await reply({ response_type: "ephemeral", replace_original: false, text: `:warning: Couldn't update APAC Inventory: ${(e as Error).message}` });
  }
  return ok();
}
