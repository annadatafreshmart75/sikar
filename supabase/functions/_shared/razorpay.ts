// Annadata Fresh Mart — shared Razorpay helpers (Supabase Edge Functions)
import { createClient } from "npm:@supabase/supabase-js@2";

export const KEY_ID = Deno.env.get("RAZORPAY_KEY_ID") ?? "";   // set in Supabase → Edge Functions → Secrets
const KEY_SECRET = Deno.env.get("RAZORPAY_KEY_SECRET") ?? "";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export async function getUser(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  return error ? null : data.user;
}

export function keyReady() { return KEY_ID.length > 0 && KEY_SECRET.length > 0; }

export async function rzp(path: string, init: RequestInit = {}) {
  const res = await fetch("https://api.razorpay.com/v1" + path, {
    ...init,
    headers: { Authorization: "Basic " + btoa(KEY_ID + ":" + KEY_SECRET), "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("RAZORPAY_" + res.status + ": " + (body?.error?.description ?? "error"));
  return body;
}

export async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export const verifyCheckoutSig = async (orderId: string, paymentId: string, sig: string) =>
  safeEq(await hmacHex(KEY_SECRET, orderId + "|" + paymentId), String(sig ?? ""));

// Mark an Annadata order paid (idempotent). Paid online orders go to "placed" so admin confirms them as usual.
export async function markPaid(id: number, paymentId: string) {
  const { data: o } = await admin.from("orders").select("id,paid,status").eq("id", id).single();
  if (!o) return null;
  if (o.paid) return o;
  const { data, error } = await admin.from("orders")
    .update({ paid: true, paid_at: new Date().toISOString(), rzp_payment_id: paymentId, status: o.status === "awaiting_payment" ? "placed" : o.status })
    .eq("id", id).eq("paid", false).select("id,paid,status").single();
  if (error) throw error;
  return data;
}
