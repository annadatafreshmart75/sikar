// Razorpay webhook (backup): marks orders paid even if the customer closed the page right after paying.
// Razorpay Dashboard → Webhooks → URL: https://kyquhiktnjoeucafrjly.supabase.co/functions/v1/razorpay-webhook
// Events: payment.captured, order.paid. Secret → Supabase secret RAZORPAY_WEBHOOK_SECRET.
import { admin, hmacHex, markPaid, safeEq } from "../_shared/razorpay.ts";

const SECRET = Deno.env.get("RAZORPAY_WEBHOOK_SECRET") ?? "";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  if (!SECRET) return new Response("webhook secret not set", { status: 503 });
  const raw = await req.text();
  const sig = req.headers.get("x-razorpay-signature") ?? "";
  if (!safeEq(await hmacHex(SECRET, raw), sig)) return new Response("bad signature", { status: 400 });
  try {
    const ev = JSON.parse(raw);
    if (ev.event === "payment.captured" || ev.event === "order.paid") {
      const p = ev.payload?.payment?.entity;
      const { data: t } = p?.order_id ? await admin.from("wallet_topups").select("id,amount").eq("rzp_order_id", p.order_id).maybeSingle() : { data: null };
      if (t) {
        if (p.amount === t.amount * 100) await admin.rpc("credit_topup", { p_id: t.id, p_payment: p.id });
      } else if (p?.order_id) {
        const { data: o } = await admin.from("orders").select("id,total,wallet_used,prize_used").eq("rzp_order_id", p.order_id).maybeSingle();
        if (o && p.amount === (o.total - o.wallet_used - o.prize_used) * 100) await markPaid(o.id, p.id);
      }
    }
  } catch (e) { console.error(e); }
  return new Response("ok");
});
