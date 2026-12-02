// Notify me: when admin puts a sabzi back in stock, email every customer who asked for it.
// Needs Edge Function secret SMTP_PASS (password of support@annadatafreshmart.com on Hostinger).
// Optional: SMTP_HOST (default smtp.hostinger.com), SMTP_USER (default support@annadatafreshmart.com), SITE_URL.
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const HOST = Deno.env.get("SMTP_HOST") ?? "smtp.hostinger.com";
const USER = Deno.env.get("SMTP_USER") ?? "support@annadatafreshmart.com";
const PASS = Deno.env.get("SMTP_PASS") ?? "";
const SITE = Deno.env.get("SITE_URL") ?? "https://annadatafreshmart.com/";
const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: auth } }, auth: { persistSession: false },
    });
    const { data: isAdmin } = await asUser.rpc("is_admin");
    if (isAdmin !== true) return json({ error: "NOT_ADMIN" }, 403);

    const b = await req.json().catch(() => ({}));
    const pid = String(b.product_id ?? "");
    const { data: p } = await admin.from("products").select("id,name_en,name_hi,in_stock,active").eq("id", pid).maybeSingle();
    if (!p || !p.active || !p.in_stock) return json({ error: "NOT_IN_STOCK" }, 400);

    const { data: reqs } = await admin.from("stock_requests").select("id,user_id").eq("product_id", pid).is("notified_at", null).limit(500);
    if (!reqs || !reqs.length) return json({ sent: 0, pending: 0 });
    if (!PASS) return json({ sent: 0, pending: reqs.length, error: "NO_SMTP" });

    const ids = [...new Set(reqs.map((r) => r.user_id))];
    const { data: profs } = await admin.from("profiles").select("id,email,full_name").in("id", ids);
    const byId = new Map((profs ?? []).map((x) => [x.id, x]));
    const tr = nodemailer.createTransport({ host: HOST, port: 465, secure: true, auth: { user: USER, pass: PASS } });
    const link = SITE + "#p/" + encodeURIComponent(p.id);
    let sent = 0;
    const done: number[] = [];
    for (const r of reqs) {
      const pr = byId.get(r.user_id);
      if (!pr?.email) { done.push(r.id); continue; }
      const first = String(pr.full_name || "").split(" ")[0] || "ji";
      try {
        await tr.sendMail({
          from: `"Annadata Fresh Mart" <${USER}>`, to: pr.email,
          subject: `${p.name_en} is back in stock 🥬 | ${p.name_hi || p.name_en} फिर से आ गई`,
          text: `Namaste ${first},\n\n${p.name_en} (${p.name_hi || ""}) is back in stock at Annadata Fresh Mart. Order now: ${link}\n\nOrder by 9 PM, delivered next morning 7–12.\n\n— Annadata Fresh Mart, Sikar`,
          html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1f2a1f">
            <h2 style="color:#1f4d2b;margin:0 0 8px">${esc(p.name_en)} is back in stock 🥬</h2>
            <p>Namaste ${esc(first)},</p>
            <p>Aapne jo sabzi maangi thi — <b>${esc(p.name_en)} (${esc(p.name_hi || "")})</b> — ab Annadata Fresh Mart par phir se mil rahi hai.</p>
            <p><a href="${link}" style="display:inline-block;background:#1f4d2b;color:#fff;text-decoration:none;padding:10px 22px;border-radius:20px;font-weight:bold">Abhi order karein</a></p>
            <p style="color:#666;font-size:13px">Raat 9 baje tak order karein, agli subah 7–12 delivery.</p>
            <p style="color:#999;font-size:12px">You got this email because you tapped "Notify me" on annadatafreshmart.com. — Annadata Fresh Mart, Sikar</p></div>`,
        });
        sent++; done.push(r.id);
      } catch (e) { console.error("mail failed", r.id, e); }
    }
    if (done.length) await admin.from("stock_requests").update({ notified_at: new Date().toISOString() }).in("id", done);
    return json({ sent, pending: reqs.length - done.length });
  } catch (e) {
    console.error(e);
    return json({ error: "FAILED" }, 500);
  }
});
