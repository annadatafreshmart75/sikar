// Verifies the Razorpay checkout signature and marks the Annadata order paid.
import { admin, cors, getUser, json, markPaid, verifyCheckoutSig } from "../_shared/razorpay.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await getUser(req);
    if (!user) return json({ error: "LOGIN_REQUIRED" }, 401);
    const b = await req.json().catch(() => ({}));
    const id = Number(b.order_id);
    const { razorpay_order_id: ro, razorpay_payment_id: rp, razorpay_signature: sig } = b;
    if (!Number.isInteger(id) || !ro || !rp || !sig) return json({ error: "BAD_INPUT" }, 400);

    const { data: o } = await admin.from("orders").select("id,rzp_order_id,paid").eq("id", id).eq("user_id", user.id).maybeSingle();
    if (!o) return json({ error: "NO_ORDER" }, 404);
    if (o.paid) return json({ paid: true, status: "placed" });
    if (o.rzp_order_id !== ro) return json({ error: "ORDER_MISMATCH" }, 400);
    if (!(await verifyCheckoutSig(ro, rp, sig))) return json({ error: "BAD_SIGNATURE" }, 400);

    const r = await markPaid(id, rp);
    return json({ paid: true, status: r?.status ?? "placed" });
  } catch (e) {
    console.error(e);
    return json({ error: "VERIFY_FAILED" }, 500);
  }
});
