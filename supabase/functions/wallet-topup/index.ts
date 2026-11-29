// Wallet top-up of any amount (min ₹100, max ₹50,000) paid by Razorpay.
// POST {action:"start", amount}  -> creates a pending top-up + Razorpay order
// POST {action:"verify", topup_id, razorpay_order_id, razorpay_payment_id, razorpay_signature} -> credits wallet once
import { admin, cors, getUser, json, KEY_ID, keyReady, rzp, verifyCheckoutSig } from "../_shared/razorpay.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (!keyReady()) return json({ error: "PAYMENT_NOT_CONFIGURED" }, 503);
    const user = await getUser(req);
    if (!user) return json({ error: "LOGIN_REQUIRED" }, 401);
    const b = await req.json().catch(() => ({}));

    if (b.action === "start") {
      const amt = Math.round(Number(b.amount));
      if (!Number.isFinite(amt) || amt < 100 || amt > 50000) return json({ error: "BAD_AMOUNT" }, 400);
      const { count } = await admin.from("wallet_topups").select("id", { count: "exact", head: true })
        .eq("user_id", user.id).gte("created_at", new Date(Date.now() - 3600e3).toISOString());
      if ((count ?? 0) >= 10) return json({ error: "TOO_MANY" }, 429);
      const { data: t, error } = await admin.from("wallet_topups").insert({ user_id: user.id, amount: amt }).select("id").single();
      if (error) throw error;
      const o = await rzp("/orders", { method: "POST", body: JSON.stringify({ amount: amt * 100, currency: "INR", receipt: "topup_" + t.id, notes: { annadata_topup: String(t.id) } }) });
      await admin.from("wallet_topups").update({ rzp_order_id: o.id }).eq("id", t.id);
      const { data: p } = await admin.from("profiles").select("full_name,phone").eq("id", user.id).maybeSingle();
      return json({ key: KEY_ID, topup_id: t.id, rzp_order_id: o.id, amount: amt * 100, name: p?.full_name ?? "", phone: p?.phone ?? "", email: user.email ?? "" });
    }

    if (b.action === "verify") {
      const id = Number(b.topup_id);
      const { razorpay_order_id: ro, razorpay_payment_id: rp, razorpay_signature: sig } = b;
      if (!Number.isInteger(id) || !ro || !rp || !sig) return json({ error: "BAD_INPUT" }, 400);
      const { data: t } = await admin.from("wallet_topups").select("id,status,rzp_order_id").eq("id", id).eq("user_id", user.id).maybeSingle();
      if (!t) return json({ error: "NO_TOPUP" }, 404);
      if (t.status === "paid") return json({ paid: true });
      if (t.rzp_order_id !== ro) return json({ error: "ORDER_MISMATCH" }, 400);
      if (!(await verifyCheckoutSig(ro, rp, sig))) return json({ error: "BAD_SIGNATURE" }, 400);
      const { error } = await admin.rpc("credit_topup", { p_id: id, p_payment: rp });
      if (error) throw error;
      return json({ paid: true });
    }
    return json({ error: "BAD_INPUT" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "TOPUP_FAILED" }, 500);
  }
});
