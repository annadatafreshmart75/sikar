// Creates (or reuses) a Razorpay order for an Annadata order the logged-in customer owns.
import { admin, cors, getUser, json, KEY_ID, keyReady, rzp } from "../_shared/razorpay.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (!keyReady()) return json({ error: "PAYMENT_NOT_CONFIGURED" }, 503);
    if (req.method === "GET") {   // health check: which mode, and do the keys work (no secrets returned)
      const ok = await rzp("/orders?count=1").then(() => true).catch(() => false);
      return json({ mode: KEY_ID.startsWith("rzp_live_") ? "live" : KEY_ID.startsWith("rzp_test_") ? "test" : "unknown", keys_work: ok });
    }
    const user = await getUser(req);
    if (!user) return json({ error: "LOGIN_REQUIRED" }, 401);
    const { order_id } = await req.json().catch(() => ({}));
    const id = Number(order_id);
    if (!Number.isInteger(id) || id <= 0) return json({ error: "BAD_INPUT" }, 400);

    const { data: o } = await admin.from("orders")
      .select("id,user_id,total,wallet_used,prize_used,pay_method,paid,status,rzp_order_id,name,phone")
      .eq("id", id).eq("user_id", user.id).maybeSingle();
    if (!o) return json({ error: "NO_ORDER" }, 404);
    if (o.paid) return json({ paid: true });
    if (o.pay_method !== "online" || o.status !== "awaiting_payment") return json({ error: "NOT_PAYABLE" }, 409);

    const amount = (o.total - (o.wallet_used ?? 0) - (o.prize_used ?? 0)) * 100;   // only what is still due
    if (amount < 100) return json({ error: "NOT_PAYABLE" }, 409);
    let rzpOrderId = o.rzp_order_id as string | null;
    if (rzpOrderId) {
      const ex = await rzp("/orders/" + rzpOrderId).catch(() => null);
      if (!ex || ex.amount !== amount || ex.status === "paid") rzpOrderId = null;
    }
    if (!rzpOrderId) {
      const created = await rzp("/orders", {
        method: "POST",
        body: JSON.stringify({ amount, currency: "INR", receipt: "annadata_" + o.id, notes: { annadata_order: String(o.id) } }),
      });
      rzpOrderId = created.id;
      await admin.from("orders").update({ rzp_order_id: rzpOrderId }).eq("id", o.id);
    }
    return json({ key: KEY_ID, rzp_order_id: rzpOrderId, amount, name: o.name, phone: o.phone, email: user.email ?? "" });
  } catch (e) {
    console.error(e);
    return json({ error: "PAYMENT_START_FAILED" }, 500);
  }
});
