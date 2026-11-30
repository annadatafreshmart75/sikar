// Delete my account: customer deletes their own account.
// Keeps order amounts for accounts/tax but removes name, phone, address and location from them.
// Blocked while the wallet has money (refund first) or an order is still being delivered.
import { admin, cors, getUser, json } from "../_shared/razorpay.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await getUser(req);
    if (!user) return json({ error: "LOGIN_REQUIRED" }, 401);
    const b = await req.json().catch(() => ({}));
    if (b.confirm !== "DELETE") return json({ error: "CONFIRM_REQUIRED" }, 400);
    const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
    if (prof?.is_admin) return json({ error: "ADMIN_ACCOUNT" }, 403);
    const { data: res, error } = await admin.rpc("anonymize_and_check_user", { p_uid: user.id });
    if (error) throw error;
    if (res !== "OK") return json({ error: res }, 409);
    // remove complaint photos stored under this user's folder
    const { data: files } = await admin.storage.from("complaint-photos").list(user.id, { limit: 1000 });
    if (files && files.length) await admin.storage.from("complaint-photos").remove(files.map((f) => `${user.id}/${f.name}`));
    const { error: e2 } = await admin.auth.admin.deleteUser(user.id);
    if (e2) throw e2;
    return json({ deleted: true });
  } catch (e) {
    console.error(e);
    return json({ error: "DELETE_FAILED" }, 500);
  }
});
