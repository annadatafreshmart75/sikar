/* Annadata Fresh Mart — storefront logic (shop, cart, login, checkout, account, story) */
(() => {
"use strict";
const C = window.CONFIG, T = window.T;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => "₹" + Number(n || 0).toLocaleString("en-IN");
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};
const ss = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
  del(k) { try { sessionStorage.removeItem(k); } catch {} }
};

/* ---------------- state ---------------- */
const S = {
  lang: store.get("af_lang", "en") === "hi" ? "hi" : "en",
  cart: store.get("af_cart", {}),            // { "id|optKey": qty }
  products: (store.get("af_products", null) || window.PRODUCTS || []).map(normProd), notify: new Set(),
  cat: "all", q: "", sort: "rel",
  loaded: false,
  session: null, profile: null, profileErr: false,
  view: "cart", lastOrder: null,
  loginStep: "start", loginEmail: "", resendAt: 0, afterLogin: null,
  accTab: "home", accData: null, accLoading: false, accErr: false, memPlan: null
};
const t = (k, vars) => { let s = (T[S.lang] && T[S.lang][k]) ?? T.en[k] ?? k; if (vars) for (const [a, b] of Object.entries(vars)) s = s.replace("{" + a + "}", b); return s; };
const pname = p => (S.lang === "hi" ? p.name_hi : p.name_en) || p.name_en;
const oname = o => (S.lang === "hi" ? o.hi : o.en) || o.en;
const defOpt = p => p.options.find(o => o.def) || p.options[0];
// sizes switched off in admin are hidden; a sabzi with no size left, or marked "not in stock", shows as Out of stock
function normProd(p) {
  const all = Array.isArray(p.options) ? p.options : [], on = all.filter(o => !o.off);
  p.oos = p.in_stock === false || !on.length;
  p.options = on.length ? on : all.slice(0, 1);
  return p;
}
const pct = o => o.mrp && o.mrp > o.price ? Math.round((o.mrp - o.price) * 100 / o.mrp) : 0;

/* ---------------- supabase ---------------- */
let sb = null;
try {
  sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce", storageKey: "af-auth" }
  });
} catch (e) { console.warn("Supabase unavailable", e); }

/* ---------------- anonymous visitor stats (no personal data) ---------------- */
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const VT = (() => {
  let isNew = false, vid, sid;
  try { vid = localStorage.getItem("af_vid"); if (!vid) { vid = rid(); isNew = true; localStorage.setItem("af_vid", vid); } } catch { vid = rid(); isNew = true; }
  try { sid = sessionStorage.getItem("af_sid"); if (!sid) { sid = rid(); sessionStorage.setItem("af_sid", sid); } } catch { sid = rid(); }
  return { vid, sid, isNew };
})();
function visitSource() {
  const q = new URLSearchParams(location.search);
  const s = (q.get("src") || q.get("utm_source") || "").toLowerCase();
  if (s) return s.slice(0, 20);
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone) return "app";
  const r = document.referrer.toLowerCase();
  if (!r || r.includes(location.hostname)) return /instagram/i.test(navigator.userAgent) ? "instagram" : /FBAN|FBAV/.test(navigator.userAgent) ? "facebook" : "direct";
  for (const k of ["instagram", "facebook", "whatsapp", "google", "youtube"]) if (r.includes(k)) return k;
  if (r.includes("wa.me") || r.includes("l.wl.co")) return "whatsapp";
  return "other";
}
const CONSENT_V = "2026-11-30";
const analyticsOK = () => { const c = store.get("af_consent", null); return !!(c && c.a === 1); };
function track(kind, item) {
  if (!sb || !analyticsOK()) return;
  const device = /Mobi|Android|iPhone/i.test(navigator.userAgent) ? "mobile" : "desktop";
  sb.rpc("track_event", { p_vid: VT.vid, p_sid: VT.sid, p_kind: kind, p_item: item || null,
    p_src: kind === "visit" ? visitSource() : null, p_device: kind === "visit" ? device : null, p_new: kind === "visit" ? VT.isNew : null }).then(() => {}, () => {});
  try { if (window.gtag && kind !== "visit") gtag("event", kind, item ? { item_name: item } : {}); } catch {}
}

async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const r = await fn(); if (r && r.error) throw r.error; return r; }
    catch (e) { last = e; if (i < tries - 1) await new Promise(r => setTimeout(r, 600 * (i + 1) * (i + 1))); }
  }
  throw last;
}
function errText(e) {
  const m = String(e?.message || e || "");
  if (!navigator.onLine || /Failed to fetch|NetworkError|network/i.test(m)) return t("errNet");
  if (e?.status === 429 || /rate limit|too many/i.test(m)) return t("errRate");
  return t("errGeneric");
}

/* ---------------- i18n ---------------- */
function applyLang() {
  document.documentElement.lang = S.lang;
  $$("[data-t]").forEach(el => { el.textContent = t(el.dataset.t); });
  $$("[data-t-html]").forEach(el => { el.innerHTML = t(el.dataset.tHtml); });
  $$("[data-ph]").forEach(el => { el.placeholder = t(el.dataset.ph); });
  $$(".lang button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.lang === S.lang)));
  $("#nextSlot").textContent = slotShort();
  renderFaq(); renderCats(); renderGrid(); renderCartUI(); renderHarvest(); renderSocial(); renderHomeTop(); renderAddrHdr(); updateWalletChip();
  if ($("#addrSheet").classList.contains("open")) openAddr(S.adMode || "list", S.adEdit);
  if ($("#offerSheet").classList.contains("open")) openOfferInfo();
  if ($("#cartDrawer").classList.contains("open")) renderDrawer();
  if ($("#accDrawer").classList.contains("open")) renderAccount();
  if ($("#loginModal").classList.contains("open")) renderLogin();
  if ($("#story").classList.contains("open")) renderTimeline();
  if (S.pdp) renderPdp();
  if ($("#heroH1")) splitHero();
}

/* ---------------- products ---------------- */
async function loadProducts() {
  if (!sb) { S.loaded = true; renderGrid(); initStage(); return; }
  try {
    const { data, error } = await withRetry(() => sb.from("products")
      .select("id,name_en,name_hi,price,mrp,kit,active,in_stock,sort,options,category,image,farm,tag_en,tag_hi")
      .eq("active", true).order("sort"), 2);
    if (error) throw error;
    const list = (data || []).filter(p => Array.isArray(p.options) && p.options.length).map(normProd);
    if (list.length) { S.products = list; store.set("af_products", list); }
  } catch (e) { console.warn("Using saved product list", e); }
  S.loaded = true;
  // drop cart lines whose product/option no longer exists
  let dropped = false;
  for (const key of Object.keys(S.cart)) if (!lineInfo(key)) { delete S.cart[key]; dropped = true; }
  if (dropped) saveCart();
  renderCats(); renderGrid(); renderCartUI(); renderHarvest(); initStage(); renderHomeTop();
  if (/^#[pr]\//.test(location.hash)) routeHash();
}
function lineInfo(key) {
  const [id, k] = key.split("|");
  const p = S.products.find(x => x.id === id); if (!p || p.oos) return null;
  const o = p.options.find(x => x.k === k); if (!o) return null;
  return { p, o };
}
function visibleProducts() {
  let list = S.products.slice();
  if (S.cat === "farm") list = list.filter(p => p.farm);
  else if (S.cat !== "all") list = list.filter(p => p.category === S.cat);
  const q = S.q.trim().toLowerCase();
  if (q) list = S.products.filter(p => [p.name_en, p.name_hi, p.category, p.tag_en].join(" ").toLowerCase().includes(q));
  if (S.sort === "low") list.sort((a, b) => defOpt(a).price - defOpt(b).price);
  if (S.sort === "high") list.sort((a, b) => defOpt(b).price - defOpt(a).price);
  if (S.sort === "off") list.sort((a, b) => pct(defOpt(b)) - pct(defOpt(a)));
  return list.filter(p => !p.oos).concat(list.filter(p => p.oos));
}

/* ---------------- notify me (out of stock) ---------------- */
async function loadMyNotify() {
  if (!sb || !S.session) { S.notify = new Set(); return; }
  try { const { data } = await sb.rpc("my_stock_requests"); S.notify = new Set(Array.isArray(data) ? data : []); } catch {}
  renderGrid(); if (S.pdp) renderPdp();
}
async function askNotify(pid) {
  if (!S.session) { S.afterLogin = "notify:" + pid; return openLogin(); }
  const { error } = await sb.rpc("request_stock", { p_id: pid });
  if (error) return toast(/TOO_MANY/.test(error.message) ? L("You already asked for many items.", "आप पहले ही बहुत सी चीज़ें माँग चुके हैं।") : errText(error));
  S.notify.add(pid); refreshCard(pid); if (S.pdp) renderPdp();
  const p = S.products.find(x => x.id === pid);
  toast(L("Done! We'll email you when it's back.", "हो गया! वापस आते ही ईमेल करेंगे।")); track("notify_me", p ? p.name_en : pid);
}

/* ---------------- shop rendering ---------------- */
function renderCats() {
  const nav = $("#cats"); if (!nav) return;
  const counts = id => id === "all" ? S.products.length : id === "farm" ? S.products.filter(p => p.farm).length : S.products.filter(p => p.category === id).length;
  nav.innerHTML = window.CATS.filter(c => counts(c.id) > 0).map(c =>
    `<button type="button" class="cat" data-cat="${c.id}" aria-current="${S.cat === c.id && !S.q}"><img src="assets/${c.img}?v=3" alt="" loading="lazy" width="48" height="48"><span>${esc(c[S.lang])}</span></button>`).join("");
}
function qtyOf(id) { return Object.entries(S.cart).filter(([k]) => k.startsWith(id + "|")); }
const notifyBtn = (p, big) => S.notify.has(p.id)
  ? `<button type="button" class="nfb on${big ? " big" : ""}" disabled>✓ ${L("We'll tell you", "बता देंगे")}</button>`
  : `<button type="button" class="nfb${big ? " big" : ""}" data-notify="${p.id}">🔔 ${L("Notify me", "मुझे बताएं")}</button>`;
function btnFor(p) {
  if (p.oos) return notifyBtn(p);
  const lines = qtyOf(p.id);
  const many = p.options.length > 1;
  if (!lines.length) return `<button type="button" class="addb" data-add="${p.id}" aria-label="${t("add")} ${esc(pname(p))}">${t("add")}${many ? `<small>${p.options.length} ${t("options")}</small>` : ""}</button>`;
  if (lines.length === 1) {
    const [key, q] = lines[0];
    return `<div class="stp"><button type="button" data-dec="${key}" aria-label="−">−</button><span class="num">${q}</span><button type="button" data-inc="${key}" aria-label="+">+</button></div>`;
  }
  const total = lines.reduce((s, [, q]) => s + q, 0);
  return `<div class="stp"><button type="button" data-sheet="${p.id}" aria-label="−">−</button><span class="num">${total}</span><button type="button" data-sheet="${p.id}" aria-label="+">+</button></div>`;
}
function cardHTML(p) {
  const lines = qtyOf(p.id);
  const o = lines.length === 1 ? lineInfo(lines[0][0]).o : defOpt(p);
  const off = p.oos ? 0 : pct(o);
  return `<article class="pc${p.oos ? " oos" : ""}" data-pid="${p.id}">
    <a class="pim" href="#p/${p.id}" data-pdp="${p.id}" aria-label="${t("pdView")}: ${esc(pname(p))}">${pic(p)}
      ${off ? `<span class="rib">${off}%<br>${t("off")}</span>` : ""}${p.oos ? `<span class="oosb">${L("Out of Stock", "स्टॉक ख़त्म")}</span>` : ""}
      ${p.farm ? `<span class="farm"><svg class="i"><use href="#leaf"/></svg>${t("ourFarm")}</span>` : ""}</a>
    ${p.oos ? `<span class="eta eta-x">&nbsp;</span>` : `<span class="eta"><svg class="i"><use href="#clock"/></svg>${esc(slotShort())}</span>`}
    <h4><a href="#p/${p.id}" data-pdp="${p.id}">${esc(pname(p))}</a></h4>
    <span class="q">${esc(oname(o))}</span>
    <div class="pf"><span><b class="num">${fmt(o.price)}</b>${o.mrp > o.price ? `<s class="num">${fmt(o.mrp)}</s>` : ""}</span>${btnFor(p)}</div>
  </article>`;
}
function renderGrid() {
  const grid = $("#grid"); if (!grid) return;
  const list = visibleProducts();
  const cat = window.CATS.find(c => c.id === S.cat);
  $("#catTitle").textContent = S.q ? `"${S.q}"` : (cat ? cat[S.lang] : "");
  $("#catCount").textContent = `(${list.length})`;
  const note = "";
  if (!S.loaded && !list.length) { grid.innerHTML = note + Array(5).fill('<div class="pc skel"><div class="pim"></div><h4>…</h4><span class="q">…</span></div>').join(""); return; }
  grid.innerHTML = note + (list.length ? list.map(cardHTML).join("") : `<div class="empty-s">${t("noResults")}</div>`);
}
function refreshCard(id) {
  const p = S.products.find(x => x.id === id); if (!p) return;
  $$(`.pc[data-pid="${id}"]`).forEach(el => { el.outerHTML = cardHTML(p); });
}
function renderHarvest() {
  const el = $("#harvestList"); if (!el) return;
  el.textContent = S.products.filter(p => p.farm).slice(0, 3).map(pname).join(" · ") || "—";
}
function renderFaq() {
  $("#faqList").innerHTML = window.FAQ.map((f, i) => `<details${i === 0 ? " open" : ""}><summary>${esc(f[S.lang][0])}<svg class="i"><use href="#chev"/></svg></summary><p>${esc(f[S.lang][1])}</p></details>`).join("");
}
const SOC = {
  instagram: { n: "Instagram", svg: '<svg viewBox="0 0 24 24"><defs><radialGradient id="igg" cx="30%" cy="107%" r="150%"><stop offset="0" stop-color="#fdf497"/><stop offset=".05" stop-color="#fdf497"/><stop offset=".45" stop-color="#fd5949"/><stop offset=".6" stop-color="#d6249f"/><stop offset=".9" stop-color="#285AEB"/></radialGradient></defs><rect width="24" height="24" rx="6" fill="url(#igg)"/><rect x="5.5" y="5.5" width="13" height="13" rx="4" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="16.4" cy="7.6" r="1.05" fill="#fff"/></svg>' },
  facebook: { n: "Facebook", svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#1877F2"/><path fill="#fff" d="M15.1 12.9l.4-2.8h-2.7V8.3c0-.8.4-1.5 1.6-1.5h1.2V4.4s-1.1-.2-2.2-.2c-2.2 0-3.7 1.4-3.7 3.9v2.1H7.3v2.8h2.4V20c.5.1 1 .1 1.5.1s1-.04 1.5-.1v-7.1h2.4z"/></svg>' },
  youtube: { n: "YouTube", svg: '<svg viewBox="0 0 24 24"><rect x="1" y="4.5" width="22" height="15" rx="4.5" fill="#FF0000"/><path fill="#fff" d="M10 8.7v6.6l5.6-3.3z"/></svg>' },
  whatsapp: { n: "WhatsApp", svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#25D366"/><path fill="#fff" d="M12 4.6a7.3 7.3 0 0 0-6.3 11l-1 3.8 3.9-1A7.3 7.3 0 1 0 12 4.6zm0 13.3a6 6 0 0 1-3.1-.9l-.2-.1-2.3.6.6-2.2-.2-.2A6 6 0 1 1 12 17.9zm3.3-4.5c-.2-.1-1.1-.5-1.2-.6-.2-.1-.3-.1-.4.1l-.6.7c-.1.1-.2.1-.4 0a4.9 4.9 0 0 1-2.4-2.1c-.2-.3.2-.3.5-1 .1-.1 0-.2 0-.3l-.5-1.3c-.1-.3-.3-.3-.4-.3h-.4a.7.7 0 0 0-.5.3 2.2 2.2 0 0 0-.7 1.6 3.8 3.8 0 0 0 .8 2 8.7 8.7 0 0 0 3.3 2.9c1.2.5 1.7.6 2.3.5.4-.1 1.1-.5 1.3-.9s.2-.8.1-.9l-.4-.1z"/></svg>' },
  gmail: { svg: '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#fff"/><path fill="#4285F4" d="M3.5 18.5h3V11L2 7.6v9.4c0 .8.7 1.5 1.5 1.5z"/><path fill="#34A853" d="M17.5 18.5h3c.8 0 1.5-.7 1.5-1.5V7.6L17.5 11z"/><path fill="#FBBC04" d="M17.5 6.4V11L22 7.6V6c0-1.4-1.6-2.2-2.7-1.4z"/><path fill="#EA4335" d="M6.5 11V6.4L12 10.5l5.5-4.1V11L12 15.1z"/><path fill="#C5221F" d="M2 6v1.6L6.5 11V6.4L4.7 5C3.6 4.2 2 5 2 6z"/></svg>' }
};
const handle = u => { try { const p = new URL(u).pathname.replace(/\/+$/, "").split("/").filter(Boolean).pop(); return p ? (p.startsWith("@") ? p : "@" + p) : u; } catch { return u; } };
function renderSocial() {
  const cards = [];
  if (C.instagram) cards.push(["instagram", C.instagram, handle(C.instagram)]);
  if (C.facebook) cards.push(["facebook", C.facebook, "Annadata Fresh Mart"]);
  if (C.youtube) cards.push(["youtube", C.youtube, handle(C.youtube)]);
  const g = $("#ctGrid");
  if (g) g.hidden = !cards.length;
  if (g) g.innerHTML = cards.map(([k, href, sub]) => `<a class="ct-card" href="${esc(href)}" target="_blank" rel="noopener"><span class="ct-ic">${SOC[k].svg}</span><div><b>${SOC[k].n}${k === "whatsapp" ? " Business" : ""}</b><small>${esc(sub)}</small></div><svg class="i ct-go"><use href="#arrow"/></svg></a>`).join("");
  const m = $("#ctMail");
  if (m) m.innerHTML = C.email ? `<span class="ct-ic">${SOC.gmail.svg}</span><div><small>${t("ctMailL")}</small><a class="ct-mail" href="mailto:${esc(C.email)}">${esc(C.email)}</a></div>` : "";
  if (m) m.hidden = !C.email;
}

/* ---------------- slots ---------------- */
// Harvest-on-order: orders until 9 PM -> picked at dawn, delivered next morning 7–12 in the hour the customer picks.
const SLOT_HOURS = [["7–8 AM", 7], ["8–9 AM", 8], ["9–10 AM", 9], ["10–11 AM", 10], ["11 AM–12 PM", 11]];
function deliveryDay() {
  const now = new Date(), add = now.getHours() < (C.orderCutoffHour ?? 21) ? 1 : 2;
  const x = new Date(now); x.setDate(x.getDate() + add);
  return { add, label: x.toLocaleDateString(S.lang === "hi" ? "hi-IN" : "en-IN", { weekday: "short", day: "numeric", month: "short" }), v: x.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) };
}
function slotOptions() {
  const d = deliveryDay();
  return [{ v: `${d.v}, 7 AM–12 PM`, l: t("slotAny"), s: t("slotAnyS") }].concat(SLOT_HOURS.map(([h]) => ({ v: `${d.v}, ${h}`, l: h, s: "" })));
}
const slotShort = () => { const d = deliveryDay(); return d.add === 1 ? t("nextTomorrow") : t("nextLater", { d: d.label }); };

/* ---------------- cart ---------------- */
function saveCart() { store.set("af_cart", S.cart); }
function setQty(key, q) {
  const info = lineInfo(key); if (!info) return;
  const before = S.cart[key] || 0;
  q = Math.max(0, Math.min(50, q));
  if (q) S.cart[key] = q; else delete S.cart[key];
  saveCart();
  refreshCard(info.p.id);
  renderCartUI();
  if ($("#optSheet").classList.contains("open")) renderSheet(info.p.id);
  if (S.pdp) { const sy = $("#pdp").scrollTop; renderPdp(); $("#pdp").scrollTop = sy; }
  if ($("#cartDrawer").classList.contains("open") && S.view === "cart") renderDrawer();
  if (q > before) { const bar = $("#mbar"); bar.classList.remove("bump"); void bar.offsetWidth; bar.classList.add("bump"); const im = $(`.pc[data-pid="${info.p.id}"] .pim`); if (im) im.classList.add("added"); }
  if (!before && q) { toast(t("added")); track("add_cart", info.p.name_en); }
  renderOffers();
}
const freeLeft = () => S.session ? (S.freeLeft ?? C.freeFirstOrders) : C.freeFirstOrders;
function deliveryHint(sub) {
  const fl = freeLeft(), left = C.freeDeliveryAbove - sub;
  if (fl > 0) return S.session && fl === 1 ? t("freeFirst1") : t("freeFirst", { n: fl });
  return left > 0 ? t("freeHint", { n: left }) : t("freeOk");
}
S.pin = store.get("af_pin", null);
function totals() {
  let sub = 0, mrp = 0, count = 0, kit = false;
  for (const [key, q] of Object.entries(S.cart)) {
    const info = lineInfo(key); if (!info) continue;
    sub += info.o.price * q; mrp += (info.o.mrp || info.o.price) * q; count += q; kit = false;
  }
  const q = S.quote && S.quote.sub === sub ? S.quote : null;
  const fee = sub === 0 || S.mode === "pickup" ? 0 : q ? q.fee : (freeLeft() > 0 || sub >= C.freeDeliveryAbove ? 0 : C.deliveryCharge);
  return { sub, mrp, fee, total: sub + fee, count, kit, lines: Object.keys(S.cart).length };
}
function renderCartUI() {
  const tt = totals();
  const bar = $("#mbar");
  const show = tt.lines > 0 && !document.body.classList.contains("lock");
  bar.classList.toggle("show", show);
  document.body.classList.toggle("has-cart", tt.lines > 0);
  for (const mn of [$("#mcartN"), $("#pdCartN")]) if (mn) { mn.hidden = !tt.count; mn.textContent = tt.count; }
  $("#mbarTotal").textContent = fmt(tt.sub);
  $("#mbarSmall").textContent = `${tt.count} ${tt.count === 1 ? t("item") : t("items")} · ${fmt(tt.sub)}`;
  const ims = Object.keys(S.cart).slice(-2).map(k => { const p = S.products?.find?.(x => x.id === k.split("|")[0]); return p ? `<img src="${imgSrc(p)}" alt="" width="40" height="40">` : ""; }).join("");
  const im = $("#mbarIm"); if (im && im.dataset.k !== ims) { im.dataset.k = ims; im.innerHTML = ims; }
  $("#mbarProg").style.width = (freeLeft() > 0 ? 100 : Math.min(100, Math.round(tt.sub * 100 / C.freeDeliveryAbove))) + "%";
}

/* ---------------- option sheet ---------------- */
let sheetPid = null;
function openSheet(pid) { sheetPid = pid; renderSheet(pid); openLayer($("#optSheet")); const pp = S.products?.find?.(x => x.id === pid); track("view_item", pp ? pp.name_en : pid); }
function renderSheet(pid) {
  const p = S.products.find(x => x.id === pid); if (!p) return;
  $("#optTitle").textContent = pname(p);
  $("#optSub").textContent = t("chooseQty");
  $("#optList").innerHTML = p.options.map(o => {
    const key = p.id + "|" + o.k, q = S.cart[key] || 0, off = pct(o);
    return `<div class="opt2"><img src="${imgSrc(p)}" alt=""><div class="on"><b>${esc(oname(o))}</b>${off ? `<em>${off}% ${t("off")}</em>` : ""}</div>
      <div class="pp"><b class="num">${fmt(o.price)}</b>${o.mrp > o.price ? `<s class="num">${fmt(o.mrp)}</s>` : ""}</div>
      ${q ? `<div class="stp"><button type="button" data-dec="${key}" aria-label="−">−</button><span class="num">${q}</span><button type="button" data-inc="${key}" aria-label="+">+</button></div>`
          : `<button type="button" class="addb" data-addkey="${key}">${t("add")}</button>`}</div>`;
  }).join("");
}

/* ---------------- layers ---------------- */
const layers = [];
function openLayer(el) {
  if (!layers.includes(el)) layers.push(el);
  el.classList.add("open"); el.setAttribute("aria-hidden", "false");
  $("#ov").classList.add("open");
  document.body.classList.add("lock");
  renderCartUI();
  setTimeout(() => { const f = el.querySelector("input,button:not(.x)"); if (f && matchMedia("(min-width:901px)").matches) f.focus({ preventScroll: true }); }, 50);
}
function closeLayer(el) {
  el = el || layers[layers.length - 1]; if (!el) return;
  el.classList.remove("open"); el.setAttribute("aria-hidden", "true");
  layers.splice(layers.indexOf(el), 1);
  if (el.id === "cartDrawer" && S.view === "done") S.view = "cart";
  if (el.id === "scratchModal" && S.session) refreshRewardsQuiet();
  if (!layers.length) { $("#ov").classList.remove("open"); document.body.classList.remove("lock"); }
  renderCartUI();
}

/* ---------------- cart drawer ---------------- */
function openCart(view = "cart") { S.view = view; renderDrawer(); openLayer($("#cartDrawer")); }
function renderDrawer() {
  const tt = totals(), body = $("#cartBody"), foot = $("#cartFoot");
  $("#cartBack").hidden = S.view !== "checkout";
  if (S.view === "done") return renderDone();
  if (!tt.lines) {
    S.view = "cart";
    $("#cartTitle").textContent = t("cart");
    body.innerHTML = `<div class="empty"><svg class="i"><use href="#bag"/></svg><h4 style="font:700 18px Mukta;color:var(--ink)">${t("emptyCart")}</h4><p>${t("emptyCartSub")}</p></div>`;
    foot.innerHTML = `<button class="btn btn-p btn-block" type="button" data-close data-goto-shop>${t("startShopping")}</button>`;
    return;
  }
  const bill = `<div class="box"><h5>${t("billDetails")}</h5>
    <div class="row"><span>${t("itemsTotal")}</span><span class="num">${tt.mrp > tt.sub ? `<s style="color:#8A938B">${fmt(tt.mrp)}</s> ` : ""}<b>${fmt(tt.sub)}</b></span></div>
    <div class="row"><span>${t("deliveryFee")}<small id="billKm" style="display:block;color:var(--ink-2);font-size:12.5px"></small></span><b class="num" id="billFee">${tt.fee ? fmt(tt.fee) : `<span class="save">${t("free")}</span>`}</b></div>
    <div class="row tot"><span>${t("grandTotal")}</span><span class="num" id="billTotal">${fmt(tt.total)}</span></div>
    <div class="row" id="billPrizeR" hidden><span>🏆 ${t("prizeLine")}</span><b class="num save" id="billPrize"></b></div>
    <div class="row" id="billWalletR" hidden><span>${t("walletLine")}</span><b class="num save" id="billWallet"></b></div>
    <div class="row tot" id="billDueR" hidden><span>${t("toPay")}</span><span class="num" id="billDue"></span></div>
    ${tt.mrp > tt.sub ? `<div class="row"><span class="save">${t("youSave")}</span><span class="save num">${fmt(tt.mrp - tt.sub)}</span></div>` : ""}</div>`;
  const fpct = freeLeft() > 0 ? 100 : Math.min(100, Math.round(tt.sub * 100 / C.freeDeliveryAbove));
  const hint = `<div class="hint"><img class="hint-ic" src="assets/ic/rider.png" alt="" width="40" height="40"><span style="flex:1">${deliveryHint(tt.sub)}<span class="hprog"><i style="width:${fpct}%"></i></span></span></div>`;
  if (S.view === "cart") {
    $("#cartTitle").textContent = `${t("cart")} · ${tt.count} ${tt.count === 1 ? t("item") : t("items")}`;
    const dd0 = deliveryDay();
    const strip = `<div class="hint cstrip"><img class="hint-ic" src="assets/ic/rider.png" alt="" width="40" height="40"><span style="flex:1"><b>🌅 ${esc(t("slotDay", { d: dd0.label }))}, 7 AM–12 PM</b><span class="cs-sub">${deliveryHint(tt.sub)}</span><span class="hprog"><i style="width:${fpct}%"></i></span></span></div>`;
    const lines = `<div class="box">` + Object.entries(S.cart).map(([key, q]) => {
      const { p, o } = lineInfo(key);
      return `<div class="line"><img src="${imgSrc(p)}" alt=""><div><b>${esc(pname(p))}</b><small>${esc(oname(o))}</small><div class="lp num">${fmt(o.price * q)}${o.mrp > o.price ? `<s>${fmt(o.mrp * q)}</s>` : ""}</div></div>
        <div class="stp"><button type="button" data-dec="${key}" aria-label="−">−</button><span class="num">${q}</span><button type="button" data-inc="${key}" aria-label="+">+</button></div></div>`;
    }).join("") + `</div>`;
    // "forgot something?" — everyday kitchen basics not yet in the cart
    const inCart = new Set(Object.keys(S.cart).map(k => k.split("|")[0]));
    const miss = ["dh", "ch", "nb", "ad", "ls", "tm", "py", "al"].map(id => S.products.find(x => x.id === id))
      .filter(p => p && !p.oos && !inCart.has(p.id) && p.options.length).slice(0, 5);
    const missBox = miss.length ? `<div class="box miss"><h5>${L("Forgot something?", "कुछ भूल तो नहीं गए?")} 🤔</h5><div class="miss-row">${miss.map(p => { const o = defOpt(p);
      return `<div class="miss-c"><img src="${imgSrc(p)}" alt="" width="64" height="64" loading="lazy"><b>${esc(pname(p))}</b><small class="num">${esc(oname(o))} · ${fmt(o.price)}</small><button type="button" class="addb" data-addkey="${p.id}|${o.k}">${t("add")}</button></div>`; }).join("")}</div></div>` : "";
    body.innerHTML = strip + lines + missBox + bill;
    foot.innerHTML = `<button class="btn btn-p btn-block" type="button" id="toCheckout">${S.session ? t("proceed") : t("loginToOrder")} · <span class="num">${fmt(tt.total)}</span></button>`;
    return;
  }
  // checkout
  $("#cartTitle").textContent = t("checkout");
  const pr = S.profile || {};
  const bal = pr.balance || 0;
  const slots = slotOptions();
  const saved = store.get("af_checkout", {});
  const payOpts = [];
  if (C.upiId) payOpts.push(`<label class="opt"><input type="radio" name="pay" value="upi"><span><b>${t("payUpi")}</b><small>${t("payUpiS")}</small></span></label>`);
  if (C.razorpay) payOpts.push(`<label class="opt"><input type="radio" name="pay" value="online" checked><span><b>${t("payOnline")} <span class="paytag">${t("payOnlineTag")}</span></b><small>${t("payOnlineS")}</small><span class="payicons"><span>UPI</span><span>PhonePe</span><span>GPay</span><span>Paytm</span><span>${t("payCards")}</span><span>${t("payNetbank")}</span></span></span></label>`);
  payOpts.push(`<label class="opt"><input type="radio" name="pay" value="cod" ${C.razorpay ? "" : "checked"}><span><b>${t("payCod")}</b><small>${t("payCodS")}</small></span></label>`);
  const dd = deductions(tt), useW = store.get("af_usew", true);
  const rwBox = dd.bal > 0 || dd.credit > 0 ? `<div class="box co-rw"><h5>${t("rwTitle")}</h5>
      ${dd.credit > 0 ? `<div class="row mini"><span>🏆 ${t("prizeApplied")}</span><b class="num save">−${fmt(dd.prize)}</b></div>` : ""}
      ${dd.bal > 0 ? `<label class="chk"><input type="checkbox" id="useWallet" ${useW ? "checked" : ""}> ${t("useWallet", { n: fmt(dd.bal) })}</label>` : ""}</div>` : "";
  const ca = curAddr();
  if (S.mode === "pickup" && !(S.stores || []).length) S.mode = "home";
  const pick = S.mode === "pickup";
  body.innerHTML = `<form id="coForm" novalidate>
    ${modeBoxHTML()}
    <div class="box"><h5>${pick ? L("Your details", "आपकी जानकारी") : t("deliverTo")}</h5>
      <div class="f" id="fName"><label for="cName">${t("name")}</label><input id="cName" autocomplete="name" value="${esc((ca && ca.name) || pr.full_name || saved.name || "")}"><span class="err"></span></div>
      <div class="f" id="fPhone"><label for="cPhone">${t("phone")}</label><input id="cPhone" inputmode="numeric" maxlength="10" autocomplete="tel-national" placeholder="98XXXXXXXX" value="${esc((ca && ca.phone) || pr.phone || saved.phone || "")}"><span class="err"></span></div>
      <div id="homeOnly" ${pick ? "hidden" : ""}><div class="f" id="fAddr"><label for="cAddr">${t("address")}</label><textarea id="cAddr" rows="2" autocomplete="street-address">${esc(ca ? addrText(ca) : (pr.address || saved.address || ""))}</textarea><span class="err"></span></div>
      <div class="f"><label for="cLand">${t("landmark")}</label><input id="cLand" value="${esc(ca ? ca.landmark || "" : (pr.landmark || saved.landmark || ""))}"></div>
      <div class="pinbox${S.pin ? " ok" : ""}" id="pinBox"><b>${t("pinTitle")}</b>
        <div class="pinbtns"><button type="button" class="btn btn-w" id="pinUse">${t("pinUse")}</button><button type="button" class="linkbtn" id="pinPick">${t("pinPick")}</button></div>
        <div id="pinMap" class="pinmap" hidden></div><small id="pinMsg">${S.pin ? t("pinHelp") : t("pinWhy")}</small><span class="err" id="pinErr"></span><div id="areaBox"></div></div></div>
    </div>
    <div class="box"><h5>${t("slot")}</h5><p class="slot-day">🌅 <b>${esc(t("slotDay", { d: deliveryDay().label }))}</b><small>${t("slotWhy")}${deliveryDay().add === 2 ? " " + t("slotLate") : ""}</small></p>
      <div class="slot-grid">${slots.map((s, i) => `<label class="slot-chip${i === 0 ? " any" : ""}"><input type="radio" name="slot" value="${esc(s.v)}" ${(saved.slotH ? saved.slotH === s.l : i === 0) ? "checked" : ""}><span><b>${esc(s.l)}</b>${s.s ? `<small>${esc(s.s)}</small>` : ""}</span></label>`).join("")}</div></div>
    ${rwBox}<div class="box" id="payBox" ${dd.due <= 0 ? "hidden" : ""}><h5>${t("pay")}</h5><div class="opts">${payOpts.join("")}</div></div>
    ${bill}</form>`;
  foot.innerHTML = `<button class="btn btn-g btn-block" type="button" id="placeBtn">${placeLabel(tt.total)}</button><p class="msg err" id="placeErr" hidden></p>${C.razorpay ? `<p class="rzpnote" id="rzpNote">🔒 ${t("payRzpSecure")}</p>` : ""}`;
  if (S.pin && !pick) showPinMap(); else refreshQuote();
  updateBill();
}

/* ---------------- delivery area + store pickup ---------------- */
S.mode = "home"; S.stores = []; S.pickStore = null; S.areaAsked = {};
function modeBoxHTML() {
  const st = S.stores || []; if (!st.length) return "";
  const pick = S.mode === "pickup";
  if (pick && !st.some(x => x.id === S.pickStore)) S.pickStore = st[0].id;
  return `<div class="box" id="modeBox"><h5>${L("How do you want your order?", "ऑर्डर कैसे चाहिए?")}</h5><div class="opts">
    <label class="opt"><input type="radio" name="dmode" value="home" ${pick ? "" : "checked"}><span><b>🏠 ${L("Home delivery", "घर पर डिलीवरी")}</b><small>${L("Next morning 7–12 at your door", "अगली सुबह 7–12 आपके दरवाज़े पर")}</small></span></label>
    <label class="opt"><input type="radio" name="dmode" value="pickup" ${pick ? "checked" : ""}><span><b>🏪 ${L("Pick up from our store", "हमारे स्टोर से ले जाएँ")}</b><small>${L("No delivery fee · ready next morning", "कोई डिलीवरी चार्ज नहीं · अगली सुबह तैयार")}</small></span></label></div>
    <div class="stores" ${pick ? "" : "hidden"}>${st.map(x => `<label class="opt st"><input type="radio" name="pstore" value="${x.id}" ${x.id === S.pickStore ? "checked" : ""}><span><b>${esc(x.name)}</b><small>${esc(x.address || "")}</small><a href="https://www.google.com/maps?q=${x.lat},${x.lng}" target="_blank" rel="noopener">${L("See on map", "मैप पर देखें")} ↗</a></span></label>`).join("")}</div></div>`;
}
function setMode(m) {
  S.mode = m === "pickup" && (S.stores || []).length ? "pickup" : "home";
  if (S.mode === "pickup" && !(S.stores || []).some(x => x.id === S.pickStore)) S.pickStore = S.stores[0].id;
  if (S.view !== "checkout" || !$("#coForm")) return;
  const pick = S.mode === "pickup";
  $$("input[name=dmode]").forEach(i => { i.checked = i.value === S.mode; });
  const sp = $("#modeBox .stores"); if (sp) sp.hidden = !pick;
  $$("input[name=pstore]").forEach(i => { i.checked = +i.value === S.pickStore; });
  const ho = $("#homeOnly"); if (ho) ho.hidden = pick;
  const h = $("#coForm .box:not(#modeBox) h5"); if (h) h.textContent = pick ? L("Your details", "आपकी जानकारी") : t("deliverTo");
  if (!pick && S.pin && !pinMap) showPinMap();
  if (pick) $("#modeBox")?.scrollIntoView({ behavior: "smooth", block: "start" });
  updateBill();
}
function renderArea(oa) {
  const box = $("#areaBox"); if (!box) return;
  if (S.mode === "pickup" || !S.pin || !S.quote || S.quote.sub == null) { box.innerHTML = ""; return; }
  if (!oa) { box.innerHTML = `<p class="area ok">✓ ${L("We deliver here.", "यहाँ डिलीवरी होती है।")}</p>`; return; }
  const k = S.pin.join(","), asked = S.areaAsked[k], st = S.stores || [];
  box.innerHTML = `<div class="area no"><b>😔 ${L("No delivery here yet", "अभी यहाँ डिलीवरी नहीं है")}</b>
    <small>${L("We'll start delivery in your area very soon. Your location has reached us — our team will talk to you.", "हम आपके इलाके में बहुत जल्द डिलीवरी शुरू करेंगे। आपकी लोकेशन हमारे पास आ गई है — हमारी टीम आपसे बात करेगी।")}</small>
    ${asked ? `<span class="area-sent">✓ ${L("Request sent. Thank you!", "रिक्वेस्ट भेज दी। धन्यवाद!")}</span>` : `<button type="button" class="btn btn-w" data-area-req>🙋 ${L("Request delivery at this location", "इस जगह डिलीवरी शुरू करने की रिक्वेस्ट")}</button>`}</div>
    ${st.length ? `<div class="area pk"><b>🏪 ${L("Or pick up from our store", "या हमारे स्टोर से ले जाएँ")}</b><small>${st.map(x => `${esc(x.name)} — ${esc(x.address || "")}`).join("<br>")}</small><button type="button" class="btn btn-p" data-go-pickup>${L("Order with store pickup", "स्टोर पिकअप के साथ ऑर्डर करें")}</button></div>` : ""}`;
}
async function requestArea() {
  if (!S.session) { S.afterLogin = "checkout"; return openLogin(); }
  if (!S.pin) return;
  const { error } = await sb.rpc("request_area", { p_lat: S.pin[0], p_lng: S.pin[1], p_address: ($("#cAddr")?.value || "").trim().slice(0, 300) || null });
  if (error) return toast(errText(error));
  S.areaAsked[S.pin.join(",")] = 1; renderArea(true); toast(L("Request sent. We'll call you soon.", "रिक्वेस्ट भेज दी। जल्द कॉल करेंगे।"));
}

/* ---------------- delivery location pin ---------------- */
let pinMap = null, pinMarker = null, qSeq = 0;
async function showPinMap(center) {
  const box = $("#pinMap"); if (!box) return;
  box.hidden = false;
  try { await AFMap.load(); } catch { $("#pinMsg").textContent = t("errNet"); return; }
  if (!$("#pinMap")) return;
  if (pinMap) { pinMap.remove(); pinMap = null; }
  const c = center || S.pin;
  pinMap = AFMap.make(box, c || AFMap.SIKAR, c ? 17 : 13);
  pinMarker = window.L.marker(c || AFMap.SIKAR, { draggable: true, icon: AFMap.icon("home"), keyboard: true, title: t("pinTitle") }).addTo(pinMap);
  pinMarker.on("dragend", () => { const p = pinMarker.getLatLng(); setPin([p.lat, p.lng]); });
  pinMap.on("click", e => { pinMarker.setLatLng(e.latlng); setPin([e.latlng.lat, e.latlng.lng]); });
  if (c) setPin(c); else $("#pinMsg").textContent = t("pinTap");
}
function setPin(p) {
  S.pin = [+(+p[0]).toFixed(6), +(+p[1]).toFixed(6)]; store.set("af_pin", S.pin);
  $("#pinBox")?.classList.add("ok"); const m = $("#pinMsg"); if (m) m.textContent = t("pinHelp"); const er = $("#pinErr"); if (er) er.textContent = "";
  refreshQuote();
}
function locateMe() {
  if (!navigator.geolocation) return showPinMap();
  $("#pinMsg").textContent = t("pinGetting");
  // some in-app browsers (Instagram, Facebook…) never answer; open the map anyway after 10 s
  let done = false;
  const fail = () => { if (done) return; done = true; const m = $("#pinMsg"); if (m) m.textContent = t("pinDenied"); showPinMap(); };
  const wait = setTimeout(fail, 10000);
  navigator.geolocation.getCurrentPosition(
    pos => { clearTimeout(wait); if (done) return; done = true; showPinMap([pos.coords.latitude, pos.coords.longitude]); },
    () => { clearTimeout(wait); fail(); },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
}
async function refreshQuote() {
  if (!sb) return;
  const seq = ++qSeq, sub = totals().sub; if (!sub) return;
  const phone = ($("#cPhone")?.value || "").replace(/\D/g, "").slice(-10);
  let data = null;
  try { ({ data } = await sb.rpc("delivery_quote", { p_sub: sub, p_lat: S.pin ? S.pin[0] : null, p_lng: S.pin ? S.pin[1] : null, p_phone: /^[6-9]\d{9}$/.test(phone) ? phone : null, p_address: ($("#cAddr")?.value || "").trim().slice(0, 300) || null })); } catch {}
  if (seq !== qSeq || !data) return;
  S.quote = { ...data, sub };
  if (Array.isArray(data.stores)) { const had = (S.stores || []).length; S.stores = data.stores; if (!had && S.stores.length && S.view === "checkout" && !$("#modeBox")) { const mb = $("#coForm"); if (mb) mb.insertAdjacentHTML("afterbegin", modeBoxHTML()); } }
  if (S.session && typeof data.free_left === "number") S.freeLeft = data.free_left;
  updateBill();
}
function updateBill() {
  const tt = totals(), btn = $("#placeBtn");
  const f = $("#billFee"); if (f) f.innerHTML = tt.fee ? fmt(tt.fee) : `<span class="save">${t("free")}</span>`;
  const tot = $("#billTotal"); if (tot) tot.textContent = fmt(tt.total);
  if (S.view === "checkout" && $("#billDueR")) {
    const dd = deductions(tt), show = dd.prize > 0 || dd.wallet > 0;
    $("#billPrizeR").hidden = !dd.prize; $("#billPrize").textContent = "−" + fmt(dd.prize);
    $("#billWalletR").hidden = !dd.wallet; $("#billWallet").textContent = "−" + fmt(dd.wallet);
    $("#billDueR").hidden = !show; $("#billDue").textContent = fmt(dd.due);
    const pb = $("#payBox"); if (pb) pb.hidden = dd.due <= 0;
    const rn = $("#rzpNote"); if (rn) rn.hidden = dd.due <= 0;
  }
  const k = $("#billKm"); if (k) k.textContent = S.quote && S.quote.km != null && S.view === "checkout" ? t("distKm", { n: S.quote.km, s: S.quote.store || "" }) : "";
  const oa = S.mode !== "pickup" && !!(S.quote && S.quote.out_of_area && S.pin);
  if (btn && !placing) { btn.textContent = placeLabel(tt.total); btn.disabled = oa; }
  renderArea(oa);
  renderCartUI();
}

/* ---------------- live order tracking ---------------- */
let trk = { id: null, map: null, mk: {}, timer: null, fitted: false };
async function openTrack(id) {
  trk.id = id; trk.fitted = false;
  $("#trackTitle").textContent = t("trackTitle", { n: id }); $("#trackSub").textContent = ""; $("#trackUpd").textContent = "";
  openLayer($("#trackSheet"));
  try { await AFMap.load(); } catch { $("#trackSub").textContent = t("errNet"); return; }
  if (trk.map) { trk.map.remove(); trk.mk = {}; }
  trk.map = AFMap.make($("#trackMap"), AFMap.SIKAR, 14);
  clearInterval(trk.timer); trk.timer = setInterval(pollTrack, 10000); pollTrack();
}
async function pollTrack() {
  if (!$("#trackSheet").classList.contains("open")) { clearInterval(trk.timer); return; }
  const { data, error } = await sb.rpc("order_tracking", { p_id: trk.id });
  if (error || !data) { $("#trackUpd").textContent = t("errNet"); return; }
  const put = (k, ll, kind) => { if (!ll) return; if (trk.mk[k]) trk.mk[k].setLatLng(ll); else trk.mk[k] = window.L.marker(ll, { icon: AFMap.icon(kind) }).addTo(trk.map); };
  if (data.lat) put("home", [data.lat, data.lng], "home");
  if (data.store) put("store", [data.store.lat, data.store.lng], "store");
  const r = data.rider;
  if (r) put("rider", [r.lat, r.lng], "rider");
  $("#trackSub").textContent = data.status === "delivered" ? t("st_delivered") + " ✓" : r ? t("trackOn", { n: r.name || t("trackRider") }) + (data.lat ? " · " + t("trackAway", { n: AFMap.km([r.lat, r.lng], [data.lat, data.lng]).toFixed(1) }) : "") : t("trackWait");
  $("#trackUpd").textContent = r ? t("trackUpd", { s: new Date(r.at).toLocaleTimeString(S.lang === "hi" ? "hi-IN" : "en-IN", { hour: "numeric", minute: "2-digit" }) }) : "";
  const pts = Object.values(trk.mk).map(m => m.getLatLng());
  if (pts.length && (!trk.fitted || r)) { trk.map.fitBounds(window.L.latLngBounds(pts).pad(0.25), { maxZoom: 17 }); trk.fitted = true; }
  if (data.status === "delivered" || data.status === "cancelled") clearInterval(trk.timer);
}
function waOrderText(order) {
  const lines = order ? order.items.map(i => `• ${i.name} (${i.opt}) × ${i.qty} = ₹${i.price * i.qty}`)
    : Object.entries(S.cart).map(([key, q]) => { const { p, o } = lineInfo(key); return `• ${p.name_en} (${o.en}) × ${q} = ₹${o.price * q}`; });
  const tt = order ? { sub: order.subtotal, fee: order.fee, total: order.total } : totals();
  return `🥬 *${order ? "Order #" + order.id : "New order"} – Annadata Fresh Mart*\n\n${lines.join("\n")}\n\nItems: ₹${tt.sub}\nDelivery: ${tt.fee ? "₹" + tt.fee : "FREE"}\n*Total: ₹${tt.total}*` +
    (order ? `\n\nName: ${order.name}\nPhone: ${order.phone}\nAddress: ${order.address}\nSlot: ${order.slot}\nPayment: ${order.pay}` : "\n\nName:\nAddress:\nSlot (7 AM–12 PM):");
}
function setErr(id, msg) { const f = $("#" + id); f.classList.toggle("bad", !!msg); f.querySelector(".err").textContent = msg || ""; }
let placing = false;
async function placeOrder() {
  if (placing) return;
  const pick = S.mode === "pickup", store0 = pick ? (S.stores || []).find(x => x.id === S.pickStore) : null;
  if (pick && !store0) { const pe = $("#placeErr"); pe.textContent = L("Please choose a store for pickup.", "पिकअप के लिए स्टोर चुनें।"); pe.hidden = false; return; }
  const name = $("#cName").value.trim(), phone = $("#cPhone").value.replace(/\D/g, "").slice(-10), address = pick ? "Store pickup: " + store0.name : $("#cAddr").value.trim(), landmark = pick ? "" : $("#cLand").value.trim();
  setErr("fName", name ? "" : t("errName")); setErr("fPhone", /^[6-9]\d{9}$/.test(phone) ? "" : t("errPhone")); setErr("fAddr", address ? "" : t("errAddr"));
  if (!name || !/^[6-9]\d{9}$/.test(phone) || !address) { $("#coForm .bad input, #coForm .bad textarea")?.focus(); return; }
  const slotH = (slotOptions().find(o => o.v === ($("input[name=slot]:checked") || {}).value) || {}).l || "";
  if (!pick) { store.set("af_checkout", { name, phone, address, landmark, slotH }); rememberAddr({ name, phone, address, landmark }); }
  if (!S.session) { S.afterLogin = "checkout"; return openLogin(); }
  if (!pick && !S.pin) { $("#pinErr").textContent = t("pinNeed"); $("#pinBox").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
  if (!pick && S.quote && S.quote.out_of_area) { renderArea(true); $("#areaBox").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
  const slot = $("input[name=slot]:checked").value, useWallet = !!$("#useWallet")?.checked;
  let pay = $("input[name=pay]:checked")?.value || "cod"; if (pay === "wallet") pay = "cod";
  const items = Object.entries(S.cart).map(([key, qty]) => { const [id, opt] = key.split("|"); return { id, opt, qty }; });
  let ref = ss.get("af_order_ref"); if (!ref) { ref = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2)); ss.set("af_order_ref", ref); }
  const btn = $("#placeBtn"), errEl = $("#placeErr");
  placing = true; btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${t("placing")}`; errEl.hidden = true;
  try {
    const { data, error } = await sb.rpc("place_order", { p_items: items, p_slot: slot, p_pay: pay, p_name: name, p_phone: phone, p_address: address, p_landmark: landmark, p_client_ref: ref, p_lat: pick ? null : S.pin[0], p_lng: pick ? null : S.pin[1], p_use_wallet: useWallet, p_pickup_store: pick ? store0.id : null });
    if (error) throw error;
    ss.del("af_order_ref");
    pay = data.pay || pay;
    S.lastOrder = { ...data, due: data.due ?? data.total, name, phone, address, slot, pay, payLabel: pay, pickupStore: store0 };
    if (typeof data.free_left === "number") S.freeLeft = data.free_left;
    S.cart = {}; saveCart();
    if (S.profile) { S.profile.balance = data.balance ?? S.profile.balance; Object.assign(S.profile, { full_name: name, phone, address, landmark }); }
    S.accData = null;
    track("order");
    S.view = "done"; renderDrawer(); renderGrid(); renderCartUI(); renderOffers(); loadRewards();
    if (pay === "online") startOnlinePay(S.lastOrder);
  } catch (e) {
    const m = String(e?.message || "");
    let msg = errText(e);
    if (m.includes("OUT_OF_AREA")) { msg = t("outArea"); S.quote = { ...(S.quote || {}), out_of_area: true }; renderArea(true); }
    else if (m.includes("BAD_STORE")) { msg = L("This store is closed now. Please choose another.", "यह स्टोर अभी बंद है। दूसरा चुनें।"); refreshQuote(); }
    else if (m.includes("BAD_LOCATION")) msg = t("pinNeed");
    else if (m.includes("LOW_BALANCE")) msg = t("payWalletLow", { n: (S.profile?.balance || 0) });
    else if (m.includes("ITEM_UNAVAILABLE")) { msg = L("Some sabzi just went out of stock. We removed it from your cart — please check and order again.", "कुछ सब्ज़ी अभी-अभी ख़त्म हो गई। कार्ट से हटा दी है — देखकर फिर से ऑर्डर करें।"); await loadProducts(); }
    else if (m.includes("BAD_DETAILS")) msg = t("errAddr");
    else if (m.includes("LOGIN_REQUIRED") || e?.code === "PGRST301") { S.afterLogin = "checkout"; openLogin(); }
    errEl.textContent = msg; errEl.hidden = false;
    btn.disabled = false; btn.textContent = placeLabel(totals().total);
  } finally { placing = false; }
}
function renderDone() {
  const o = S.lastOrder; if (!o) { S.view = "cart"; return renderDrawer(); }
  const online = o.pay === "online", due = online && !o.paid, amt = o.due ?? o.total;
  $("#cartTitle").textContent = due ? t("payPendingTitle") : t("orderPlaced");
  const upi = o.pay === "upi" && C.upiId && !o.upiDone;
  const upiLink = `upi://pay?pa=${encodeURIComponent(C.upiId)}&pn=${encodeURIComponent(C.upiName)}&am=${o.total}&cu=INR&tn=${encodeURIComponent("Annadata order " + o.id)}`;
  $("#cartBody").innerHTML = (due ? `<div class="done"><div class="tick wait">₹</div><h4>${t("payPendingTitle")}</h4>
    <p><b>${t("orderNo", { n: o.id })}</b> · <span class="num">${fmt(amt)}</span><br>${t("payPendingSub")}</p></div>
    <div class="box"><button class="btn btn-g btn-block" type="button" id="payNowBtn" data-pay-order="${o.id}">${t("payNowBtn", { n: amt.toLocaleString("en-IN") })}</button>
      <button class="btn btn-w btn-block" type="button" id="toCodBtn" style="margin-top:8px">${t("payCodInstead")}</button><p class="msg err" id="payErr" hidden></p></div>`
    : `<div class="done"><div class="tick"><svg class="i"><use href="#check"/></svg></div><h4>${t("orderPlaced")}</h4>
    <p><b>${t("orderNo", { n: o.id })}</b> · <span class="num">${fmt(o.total)}</span><br>${esc(t("orderPlacedSub", { slot: o.slot }))}</p>${o.pickupStore ? `<p class="pickok">🏪 ${L("Pick up from", "यहाँ से लें")}: <b>${esc(o.pickupStore.name)}</b><br><small>${esc(o.pickupStore.address || "")}</small> · <a href="https://www.google.com/maps?q=${o.pickupStore.lat},${o.pickupStore.lng}" target="_blank" rel="noopener">${L("Map", "मैप")} ↗</a></p>` : ""}${online ? `<p class="paidok">✓ ${t("paidOk", { n: amt.toLocaleString("en-IN") })}</p>` : ""}</div>`) + `
    <p class="tk-done"><button class="linkbtn tk-link" type="button" data-g-tokri-done>🧺 ${L("Want this every week? Make it a tokri", "हर हफ़्ते यही चाहिए? टोकरी बनाओ")}</button></p>
    ${upi ? `<div class="box"><h5>${t("upiPayTitle")}</h5><a class="btn btn-g btn-block" href="${upiLink}">${t("upiPayBtn", { n: o.total })}</a>
      <div class="f" style="margin-top:12px" id="fRef"><label for="upiRef">${t("upiRef")}</label><input id="upiRef" inputmode="numeric" maxlength="22"><span class="err"></span></div>
      <button class="btn btn-o btn-block" type="button" id="upiRefBtn">${t("upiRefBtn")}</button></div>` : ""}
    <div class="box">${o.items.map(i => `<div class="row"><span>${esc(i.name)} (${esc(i.opt)}) × ${i.qty}</span><b class="num">${fmt(i.price * i.qty)}</b></div>`).join("")}
      <div class="row tot"><span>${t("grandTotal")}</span><span class="num">${fmt(o.total)}</span></div>
      ${o.prize_used ? `<div class="row"><span>🏆 ${t("prizeLine")}</span><b class="num save">−${fmt(o.prize_used)}</b></div>` : ""}
      ${o.wallet_used ? `<div class="row"><span>${t("walletLine")}</span><b class="num save">−${fmt(o.wallet_used)}</b></div>` : ""}
      ${o.prize_used || o.wallet_used ? `<div class="row tot"><span>${amt > 0 ? t("toPay") : t("paidByRw")}</span><span class="num">${fmt(amt)}</span></div>` : ""}</div>`;
  $("#cartFoot").innerHTML = `<button class="btn btn-p btn-block" type="button" data-open-orders>${t("viewOrders")}</button>
    <p class="msg"><button class="linkbtn" type="button" data-close data-goto-shop>${t("continueShop")}</button></p>`;
}
/* ---------------- Razorpay online payment ---------------- */
function placeLabel(total) {
  const tt = totals(), due = S.view === "checkout" ? deductions(tt).due : (total ?? tt.total);
  if (S.view === "checkout" && tt.total && due <= 0) return t("placeFree");
  const pay = $("input[name=pay]:checked")?.value;
  return t(pay === "online" ? "payAndPlace" : "placeOrder", { n: Number(due || 0).toLocaleString("en-IN") });
}
let rzpLoad = null;
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  if (!rzpLoad) rzpLoad = new Promise((ok, no) => {
    const sc = document.createElement("script"); sc.src = "https://checkout.razorpay.com/v1/checkout.js"; sc.async = true;
    sc.onload = ok; sc.onerror = () => { rzpLoad = null; no(new Error("RZP_LOAD")); }; document.head.appendChild(sc);
  });
  return rzpLoad;
}
let paying = false;
function payBusy(on) {
  paying = on;
  const b = $("#payNowBtn"); if (b) { b.disabled = on; b.innerHTML = on ? `<span class="spin"></span>${t("payOpening")}` : t("payNowBtn", { n: (S.lastOrder?.due ?? S.lastOrder?.total ?? 0).toLocaleString("en-IN") }); }
}
function payError(msg) {
  const el = $("#payErr"); if (el) { el.textContent = msg; el.hidden = false; } else toast(msg);
}
async function fnCall(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let code = "";
    try { code = (await error.context.json()).error || ""; } catch {}
    const e = new Error(code || error.message); e.code = code; throw e;
  }
  return data;
}
async function startOnlinePay(o) {
  if (!o || paying) return;
  payBusy(true);
  try {
    const [d] = await Promise.all([fnCall("razorpay-order", { order_id: o.id }), loadRazorpay()]);
    if (d.paid) { o.paid = true; afterPaid(o); return; }
    const rz = new window.Razorpay({
      key: d.key, order_id: d.rzp_order_id, amount: d.amount, currency: "INR",
      name: "Annadata Fresh Mart", description: t("orderNo", { n: o.id }),
      image: new URL("assets/icon-192.png", location.href).href,
      prefill: { name: d.name || o.name || "", contact: d.phone || o.phone || "", email: d.email || "" },
      notes: { annadata_order: String(o.id) },
      theme: { color: "#1F4D2B" },
      handler: async r => {
        payBusy(true);
        try {
          await fnCall("razorpay-verify", { order_id: o.id, ...r });
          o.paid = true; afterPaid(o);
        } catch (e) { payBusy(false); payError(t("payVerifyErr")); }
      },
      modal: { ondismiss: () => { payBusy(false); if (!o.paid) toast(t("payCancelled")); } }
    });
    rz.on("payment.failed", () => toast(t("payFailed")));
    rz.open();
    payBusy(false);
  } catch (e) {
    payBusy(false);
    const c = e.code || e.message || "";
    if (c === "NOT_PAYABLE") { toast(t("errGeneric")); S.accData = null; return; }
    payError(c === "RZP_LOAD" || !navigator.onLine ? t("errNet") : t("payStartErr"));
  }
}
function afterPaid(o) {
  paying = false; S.accData = null; track("paid");
  toast(t("paidOk", { n: (o.due ?? o.total).toLocaleString("en-IN") }));
  if (S.lastOrder && S.lastOrder.id === o.id) { S.lastOrder.paid = true; if (layers.includes($("#cartDrawer"))) { S.view = "done"; renderDone(); } }
  if (layers.includes($("#accDrawer"))) loadAccount(true);
}
async function switchToCod(id) {
  try {
    const { error } = await sb.rpc("switch_to_cod", { p_order: id }); if (error) throw error;
    if (S.lastOrder && S.lastOrder.id === id) { S.lastOrder.pay = "cod"; S.lastOrder.payLabel = "cod"; renderDone(); }
    S.accData = null; toast(t("codSwitched"));
    if (layers.includes($("#accDrawer"))) loadAccount(true);
  } catch (e) { payError(errText(e)); }
}
async function submitUpiRef() {
  const v = $("#upiRef").value.replace(/\s/g, "");
  if (v.length < 6) return setErr("fRef", t("upiRef"));
  try { const { error } = await sb.rpc("submit_upi_ref", { p_order: S.lastOrder.id, p_ref: v }); if (error) throw error; S.lastOrder.upiDone = true; toast(t("upiRefOk")); renderDone(); }
  catch (e) { setErr("fRef", errText(e)); }
}

/* ---------------- auth ---------------- */
function openLogin() { S.loginStep = S.loginStep === "code" && S.loginEmail ? "code" : "start"; renderLogin(); openLayer($("#loginModal")); }
const agreeBox = id => `<div class="f agree" id="fAgree"><label class="chk"><input type="checkbox" id="${id}" ${ss.get("af_agree") === CONSENT_V ? "checked" : ""}><span>${t("agreeTxt")}</span></label><span class="err"></span></div>`;
function renderLogin() {
  const b = $("#loginBody");
  if (S.loginStep === "consent") {
    b.innerHTML = `<h3 id="loginTitle">${t("consentTitle")}</h3><p class="sub">${t("consentSub")}</p>${agreeBox("cAgree")}<button class="btn btn-p btn-block" type="button" data-consent-ok>${t("consentBtn")}</button>`;
    return;
  }
  if (S.loginStep === "start") {
    b.innerHTML = `<h3 id="loginTitle">${t("loginTitle")}</h3><p class="sub">${t("loginSub")}</p>${store.get("af_ref", null) ? `<p class="refnote">🎁 ${L("Friend's code applied: you get ₹50 after login", "दोस्त का कोड लगा है: लॉगिन के बाद ₹50 मिलेंगे")}</p>` : ""}
      ${agreeBox("lAgree")}
      <button class="gbtn" type="button" id="gLogin"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>${t("google")}</button>
      <div class="or">${t("orEmail")}</div>
      <form id="emailForm" novalidate><div class="f" id="fEmail"><label for="lEmail">${t("email")}</label><input id="lEmail" type="email" inputmode="email" autocomplete="email" value="${esc(S.loginEmail)}" placeholder="name@gmail.com"><span class="err"></span></div>
      <button class="btn btn-p btn-block" type="submit" id="sendBtn"><svg class="i"><use href="#mail"/></svg>${t("sendCode")}</button></form>
      <p class="msg err" id="loginErr" hidden></p>`;
  } else {
    b.innerHTML = `<h3 id="loginTitle">${t("codeTitle")}</h3><p class="sub">${esc(t("codeSub", { e: S.loginEmail }))}</p>
      <form id="codeForm" novalidate><div class="f" id="fCode"><label for="lCode">${t("code")}</label><input id="lCode" class="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9]*"><span class="err"></span></div>
      <button class="btn btn-p btn-block" type="submit" id="verifyBtn">${t("verify")}</button></form>
      <p class="msg"><button class="linkbtn" type="button" id="resendBtn"></button> · <button class="linkbtn" type="button" id="changeEmail">${t("changeEmail")}</button></p>
      <p class="msg err" id="loginErr" hidden></p>`;
    tickResend();
  }
}
let resendTimer;
function tickResend() {
  clearInterval(resendTimer);
  const upd = () => { const b = $("#resendBtn"); if (!b) return clearInterval(resendTimer); const s = Math.ceil((S.resendAt - Date.now()) / 1000); b.disabled = s > 0; b.textContent = s > 0 ? t("resendIn", { n: s }) : t("resend"); if (s <= 0) clearInterval(resendTimer); };
  upd(); resendTimer = setInterval(upd, 1000);
}
function loginErr(msg) { const e = $("#loginErr"); if (e) { e.textContent = msg; e.hidden = !msg; } }
async function sendCode(email) {
  if (!sb) return loginErr(t("errNet"));
  const btn = $("#sendBtn") || $("#resendBtn");
  if (btn) btn.disabled = true;
  loginErr("");
  try {
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } });
    if (error) throw error;
    S.loginEmail = email; S.loginStep = "code"; S.resendAt = Date.now() + 60000; store.set("af_login_email", email);
    renderLogin(); setTimeout(() => $("#lCode")?.focus(), 60);
  } catch (e) {
    const m = String(e?.message || "");
    loginErr(e?.status === 429 || /rate|seconds/i.test(m) ? t("errRate") : (!navigator.onLine || /fetch/i.test(m)) ? t("errNet") : t("errEmailSend"));
    if (btn) btn.disabled = false;
  }
}
async function verifyCode(code) {
  const btn = $("#verifyBtn"); btn.disabled = true; btn.innerHTML = `<span class="spin"></span>`; loginErr("");
  try {
    afBusy(L("Checking OTP… logging you in", "OTP जाँच रहे हैं… लॉगिन हो रहा है"));
    const { data, error } = await sb.auth.verifyOtp({ email: S.loginEmail, token: code, type: "email" });
    if (error) throw error;
    await onSignedIn(data.session);
    afBusyEnd();
  } catch (e) {
    afBusyEnd();
    const m = String(e?.message || "");
    setErr("fCode", e?.status === 429 || /rate/i.test(m) ? t("errRate") : (!navigator.onLine || /fetch/i.test(m)) ? t("errNet") : t("errCode"));
    btn.disabled = false; btn.textContent = t("verify");
  }
}
async function googleLogin() {
  if (!sb) return loginErr(t("errNet"));
  ss.set("af_after_login", S.afterLogin || "");
  afBusy(L("Opening Google login…", "Google लॉगिन खुल रहा है…"));
  setTimeout(afBusyEnd, 8000);
  const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } } });
  if (error) { afBusyEnd(); loginErr(errText(error)); }
}
/* loading screen reused while logging in */
function afBusy(msg) { if (window.afShowSplash) window.afShowSplash(msg); }
function afBusyEnd() { if (window.afHideSplash) window.afHideSplash(true); }
async function loadProfile() {
  await loadProfile0();
  const f = $("#fest"); if (f) winterGreet(f, S.lang, festName());
}
async function loadProfile0() {
  if (!S.session) { S.profile = null; return; }
  const u = S.session.user;
  try {
    const { data } = await withRetry(() => sb.rpc("ensure_profile"), 3);
    S.profile = data; S.profileErr = false;
  } catch (e) {
    console.warn("profile load failed", e);
    // never block the user: fall back to what the login itself tells us
    S.profile = S.profile || { id: u.id, email: u.email, full_name: u.user_metadata?.full_name || u.user_metadata?.name || "", balance: 0 };
    S.profileErr = true;
  }
  $("#accDot").hidden = false;
  seedAddrFromProfile(); updateWalletChip();
}
async function loadFreeLeft() {
  try { const { data } = await sb.rpc("my_delivery_info"); if (data && typeof data.free_left === "number") S.freeLeft = data.free_left; if (data && data.lat && !S.pin) S.pin = [data.lat, data.lng]; } catch {}
  renderCartUI();
}
async function onSignedIn(session) {
  if (!session) return;
  const first = !S.session;
  S.session = session;
  await loadProfile();
  if (S.profile && S.profile.prefs && S.profile.prefs.family) { S.prefs = Object.assign(S.prefs, S.profile.prefs); store.set("af_prefs", S.prefs); renderCook(); }
  tryApplyRef(); loadLastOrder();
  await needConsent();
  await loadFreeLeft();
  loadRewards();
  S.loginStep = "start";
  if ($("#loginModal").classList.contains("open")) closeLayer($("#loginModal"));
  if (first) toast(t("welcome", { n: (S.profile?.full_name || session.user.email || "").split(" ")[0].split("@")[0] }));
  const next = S.afterLogin || ss.get("af_after_login"); S.afterLogin = null; ss.del("af_after_login");
  await loadMyNotify();
  if (next && next.startsWith("notify:")) askNotify(next.slice(7));
  else if (next === "addr") openAddr("list");
  else if (next === "checkout" && totals().lines) openCart("checkout");
  else if (next === "membership") openAccount("wallet", true);
  else if (next === "orders") openAccount("orders");
  if ($("#cartDrawer").classList.contains("open")) renderDrawer();
  if ($("#accDrawer").classList.contains("open")) renderAccount();
}
async function logout() {
  try { await sb.auth.signOut({ scope: "local" }); } catch {}
  S.session = null; S.profile = null; S.accData = null; S.notify = new Set(); S.rw = null; S.lastOrd = null; S.ref = null; renderReorder(); renderScratchStrip(); $("#accDot").hidden = true; if ($("#fest")) winterGreet($("#fest"), S.lang, "");
  closeLayer($("#accDrawer")); toast(t("loggedOut"));
}

/* ---------------- account ---------------- */
function openAccount(tab, member) {
  if (!S.session) { S.afterLogin = member ? "membership" : tab === "orders" ? "orders" : null; return openLogin(); }
  S.accTab = tab || S.accTab; S.memPlan = member ? (S.memPlan || "saathi") : null;
  renderAccount(); openLayer($("#accDrawer")); loadAccount();
}
async function loadAccount(force) {
  if (!S.session || S.accLoading) return;
  if (S.accData && !force) return renderAccount();
  S.accLoading = true; S.accErr = false; renderAccount();
  const uid = S.session.user.id;
  try {
    if (S.profileErr) await loadProfile();
    const [o, w, m] = await Promise.all([
      withRetry(() => sb.from("orders").select("id,items,total,wallet_used,prize_used,pay_method,status,paid,slot,created_at,status_times").eq("user_id", uid).order("created_at", { ascending: false }).limit(30), 2),
      withRetry(() => sb.from("wallet_txns").select("amount,kind,note,created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(30), 2),
      withRetry(() => sb.from("membership_requests").select("plan,amount,credit,status,created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(10), 2)
    ]);
    const [rt, cp, bk] = await Promise.all([
      sb.from("order_ratings").select("order_id,stars").eq("user_id", uid),
      sb.from("complaints").select("id,order_id,status,refund,resolution,created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(30),
      sb.from("baskets").select("*").eq("user_id", uid).order("created_at")
    ]);
    S.accData = { orders: o.data || [], txns: w.data || [], reqs: m.data || [], ratings: Object.fromEntries((rt.data || []).map(r => [r.order_id, r.stars])), complaints: cp.data || [], baskets: bk.data || [] };
  } catch (e) { console.warn(e); S.accErr = true; }
  S.accLoading = false; renderAccount();
}
const chipCls = s => s === "delivered" ? "ok" : s === "cancelled" ? "no" : "wait";
const dt = s => new Date(s).toLocaleDateString(S.lang === "hi" ? "hi-IN" : "en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
function renderAccount() {
  const b = $("#accBody"); if (!b) return;
  if (!S.session) { b.innerHTML = `<div class="empty"><img src="assets/ic/profile.png" alt="" width="72" height="72" style="margin:0 auto 6px"><p>${t("loginSub")}</p><button class="btn btn-p" type="button" data-login style="margin-top:14px">${t("loginTitle")}</button></div>`; return; }
  const p = S.profile || {}, nm = p.full_name || (p.email || "").split("@")[0] || "Annadata";
  const bal = S.rw ? S.rw.wallet : p.balance || 0;
  const back = title => `<div class="ac-sub"><button class="ac-back" type="button" data-tab="home" aria-label="Back"><svg class="i"><use href="#back"/></svg></button><h5>${title}</h5></div>`;
  const row = (ic, label, attrs) => `<button class="ac-row" type="button" ${attrs}>${ICO(ic)}<span>${label}</span><svg class="i ch"><use href="#chev"/></svg></button>`;
  const link = (ic, label, href) => `<a class="ac-row" href="${href}">${ICO(ic)}<span>${label}</span><svg class="i ch"><use href="#chev"/></svg></a>`;
  const wait = () => S.accLoading && !S.accData ? `<p class="msg">${t("loadingAcc")}</p>` : S.accErr && !S.accData ? `<div class="empty"><p>${t("loadErr")}</p><button class="btn btn-o" type="button" id="accRetry" style="margin-top:12px">${t("retry")}</button></div>` : "";
  let body = "";
  const GV = { refer: [L("Invite friends", "दोस्त को बुलाओ"), referView], tokri: [L("My tokri", "मेरी टोकरी"), tokriView], claim: [L("Get money back", "पैसा वापस लें"), claimView] };
  if (GV[S.accTab] && !S.memPlan) { b.innerHTML = back(GV[S.accTab][0]) + (S.accTab === "refer" ? referView() : wait() || GV[S.accTab][1]()); return; }
  if (S.memPlan) body = back(t("wlAdd")) + memberHTML();
  else if (S.accTab === "orders") {
    const os = S.accData?.orders || [];
    S.revFor = (os.find(x => x.status === "delivered") || {}).id;
    body = back(t("acOrders")) + (wait() || (os.length ? os.map(orderCard).join("") : `<div class="empty"><img src="assets/ic/orders.png" alt="" width="72" height="72" style="margin:0 auto 6px"><p>${t("noOrders")}</p></div>`));
  } else if (S.accTab === "wallet") {
    const tx = S.accData?.txns || [], rq = S.accData?.reqs || [];
    const feat = (ic, h, sub) => `<div class="wl-f">${ICO(ic)}<span><b>${h}</b><small>${sub}</small></span></div>`;
    body = back(t("acWallet")) + `<div class="wl-hero"><img class="wl-art" src="assets/ic/wallet.png" alt="" width="104" height="104"><span class="wl-brand">annadata</span><b class="wl-name">WALLET</b>
      <div class="wl-bal"><small>${t("balance")}</small><b class="num">${fmt(bal)}</b></div></div>
      <div class="wl-feats">${feat("tap", t("wlF1"), t("wlF1s"))}${feat("gift", t("wlF2"), t("wlF2s"))}${feat("receipt", t("wlF3"), t("wlF3s"))}</div>
      <button class="btn btn-p btn-block wl-add" type="button" data-mem-start>${t("wlAdd")}</button>` + rewardsHTML() +
      (rq.length ? `<div class="box">${rq.map(r => `<div class="tx"><span>${r.plan === "parivar" ? "Parivar" : "Saathi"} · ${fmt(r.amount)}</span><span class="chip ${r.status === "approved" ? "ok" : r.status === "rejected" ? "no" : "wait"}">${esc(r.status)}</span></div>`).join("")}</div>` : "") +
      (wait() || (tx.length ? `<h6 class="ac-h6">${t("wlTx")}</h6><div class="box">${tx.map(x => `<div class="tx"><span>${esc(x.note || x.kind)}<br><small style="color:var(--ink-3)">${dt(x.created_at)}</small></span><span class="num ${x.amount > 0 ? "pos" : ""}">${x.amount > 0 ? "+" : "−"}${fmt(Math.abs(x.amount))}</span></div>`).join("")}</div>` : ""));
  } else if (S.accTab === "delete") {
    body = back(t("delRow")) + `<div class="box del-box"><h5>${t("delTitle")}</h5><p class="tp-sub">${t("delWhat")}</p>
      <ul class="del-list"><li>${t("delL1")}</li><li>${t("delL2")}</li><li>${t("delL3")}</li><li>${t("delL4")}</li></ul>
      <p class="tp-sub">${t("delTip")} <button class="linkbtn" type="button" data-export>${t("exRow")}</button></p>
      <div class="f" id="fDel"><label for="delConfirm">${t("delType")}</label><input id="delConfirm" autocomplete="off" autocapitalize="characters" placeholder="DELETE"><span class="err"></span></div>
      <button class="btn btn-block del-btn" type="button" data-del-go>${t("delBtn")}</button></div>`;
  } else if (S.accTab === "help") {
    const os = (S.accData?.orders || []).slice(0, 10);
    body = back(t("acHelp")) + `<a class="hp-mail" href="mailto:${esc(C.email)}?subject=${encodeURIComponent("Help – Annadata Fresh Mart")}">${ICO("mail")}<span><b>${t("hpMail")}</b><small>${esc(C.email)}</small></span><svg class="i ch"><use href="#chev"/></svg></a>
      <div class="box hp-form"><h5>${t("hpTitle")}</h5><p class="tp-sub">${t("hpSub")}</p>
      ${os.length ? `<div class="f"><label for="hpOrder">${t("hpOrder")}</label><select id="hpOrder"><option value="">${t("hpNoOrder")}</option>${os.map(o => `<option value="${o.id}">#${o.id} · ${fmt(o.total)} · ${esc(t("st_" + o.status))}</option>`).join("")}</select></div>` : ""}
      <div class="f" id="fHelp"><label for="hpMsg">${t("hpMsg")}</label><textarea id="hpMsg" rows="4" maxlength="1000" placeholder="${esc(t("reportPh"))}"></textarea><span class="err"></span></div>
      <button class="btn btn-p btn-block" type="button" data-help-send>${t("hpSend")}</button></div>`;
  } else if (S.accTab === "profile") {
    body = back(t("acProfile")) + `<form id="profForm" class="box" novalidate>
      <div class="f"><label for="pName">${t("name")}</label><input id="pName" autocomplete="name" value="${esc(p.full_name || "")}"></div>
      <div class="f" id="fPPhone"><label for="pPhone">${t("phone")}</label><input id="pPhone" inputmode="numeric" maxlength="10" value="${esc(p.phone || "")}"><span class="err"></span></div>
      <div class="f"><label for="pAddr">${t("address")}</label><textarea id="pAddr" rows="2">${esc(p.address || "")}</textarea></div>
      <div class="f"><label for="pLand">${t("landmark")}</label><input id="pLand" value="${esc(p.landmark || "")}"></div>
      <button class="btn btn-p btn-block" type="submit" id="profSave">${t("save")}</button></form>`;
  } else {
    body = `<div class="ac-hero"><span class="avatar">${esc((nm || "A")[0].toUpperCase())}</span><b>${esc(nm)}</b><small>${esc([p.phone, p.email || S.session.user.email].filter(Boolean).join(" · "))}</small></div>
      <div class="ac-tiles">
        <button type="button" data-tab="orders">${ICO("orders")}<span>${t("acOrders")}</span></button>
        <button type="button" data-tab="wallet">${ICO("wallet")}<span>${t("acWalletS")}</span><em class="num">${fmt(bal)}</em></button>
        <button type="button" data-tab="help">${ICO("help")}<span>${t("acHelp")}</span></button>
      </div>${growHomeHTML()}
      <div class="ac-grp"><h6>${t("acInfo")}</h6>${row("cart", L("My weekly tokri", "मेरी हफ़्ते की टोकरी"), 'data-g-tab="tokri"')}${row("home", t("acAddr"), "data-open-addr")}${row("profile", t("acProfile"), 'data-tab="profile"')}${row("orders", t("acOrders"), 'data-tab="orders"')}${row("receipt", t("exRow"), "data-export")}</div>
      <div class="ac-grp"><h6>${t("acPay")}</h6>${row("wallet", t("acWallet"), 'data-tab="wallet"')}${row("gift", t("acRewards"), 'data-tab="wallet"')}</div>
      <div class="ac-grp"><h6>${t("acOther")}</h6>
        <div class="ac-row">${ICO("lang")}<span>${t("acLang")}</span><div class="lang" role="group" aria-label="Language"><button type="button" data-lang="en" aria-pressed="${S.lang === "en"}">EN</button><button type="button" data-lang="hi" aria-pressed="${S.lang === "hi"}">हिं</button></div></div>
        ${row("help", t("acHelp"), 'data-tab="help"')}${row("share", t("acShare"), "data-share-app")}${link("terms", t("acTerms"), "terms.html")}${link("shield", t("acPrivacy"), "privacy.html")}${row("info", t("ckSettings"), "data-cookie-settings")}${row("logout", t("delRow"), 'data-tab="delete"')}</div>
      <button class="ac-row ac-out" type="button" id="logoutBtn">${ICO("logout")}<span>${t("logout")}</span></button>`;
  }
  b.innerHTML = body;
}
function rewardsHTML() {
  const rw = S.rw; if (!rw) return "";
  const c = rw.card, cr = rw.credits || [];
  let h = "";
  if (c) h += `<div class="tx"><span>${c.scratched ? `${PRIZE_EMOJI[c.prize] || "🏆"} <b>${esc(c["label_" + S.lang] || c.label_en)}</b><br><small style="color:var(--ink-3)">${t("scCardNo", { n: c.card_no })} · ${prizeNote(c.prize)}</small>` : `🎁 <b>${t("scReady")}</b>`}</span>${c.scratched ? `<button class="btn btn-w" type="button" data-scr-share style="min-height:38px;padding:0 12px;font-size:14px">📤</button>` : `<button class="btn btn-g" type="button" data-scr-open style="min-height:38px;padding:0 12px;font-size:14px">${t("scBtn")}</button>`}</div>`;
  for (const x of cr) h += `<div class="tx"><span>${esc(x.label)}<br><small style="color:var(--ink-3)">${t("crValid", { a: dt(x.valid_from), b: dt(x.valid_to) })}${x.min_order ? " · " + t("crMin", { n: x.min_order }) : ""}</small></span><span class="num pos">${fmt(x.remaining)}</span></div>`;
  if (!h && rw.active && rw.window_open && !rw.phone_used) h = `<div class="tx"><span>🎁 ${t("scProg", { p: rw.progress.toLocaleString("en-IN"), n: rw.need.toLocaleString("en-IN"), d: daysLeft(rw.deadline) })}</span></div>`;
  return h ? `<div class="rw"><h5 style="margin-bottom:6px">${t("rwMine")}</h5>${h}</div>` : "";
}
function orderCard(o) {
  const steps = ["placed", "confirmed", "out_for_delivery", "delivered"];
  const cur = o.status === "awaiting_payment" ? 0 : steps.indexOf(o.status);
  const st = o.status_times || {};
  const when = st.delivered ? t("deliveredOn", { d: dt(st.delivered) }) : t("deliveryOn", { s: o.slot || "" });
  const track = o.status === "cancelled" ? "" : `<div class="trk"><span class="bar" style="width:${Math.max(0, cur) * 25.3}%"></span>${steps.map((k, i) => `<div class="st ${i < cur || (i === cur && k === "delivered") ? "done" : i === cur ? "now" : ""}"><i>${i < cur || (i === cur && k === "delivered") ? "✓" : ""}</i>${t("tr" + (i + 1))}</div>`).join("")}</div>`;
  const due = o.status === "awaiting_payment" && o.pay_method === "online" && !o.paid, amt = o.total - (o.wallet_used || 0) - (o.prize_used || 0);
  const msg = (o.status !== "delivered" ? `<div class="msgline">${due ? t("m_awaiting_online") : t("m_" + o.status)}</div>` : "") +
    (due ? `<button class="btn btn-g btn-block" type="button" data-paynow="${o.id}" data-amt="${amt}" style="margin-top:10px">${t("payNowBtn", { n: Number(amt).toLocaleString("en-IN") })}</button><button class="linkbtn" type="button" data-tocod="${o.id}" style="margin-top:6px;font-size:14px">${t("payCodInstead")}</button>` : "") + (o.status === "out_for_delivery" ? `<button class="btn btn-g btn-block" type="button" data-track="${o.id}" style="margin-top:10px">${t("trackLive")}</button>` : "");
  const rep = S.reportFor === o.id ? `<div class="f" style="margin-top:10px"><textarea id="repText" rows="3" placeholder="${esc(t("reportPh"))}"></textarea><span class="err" id="repErr"></span></div><button class="btn btn-p btn-block" type="button" data-rep-send="${o.id}">${t("reportSend")}</button>`
    : `<p style="margin-top:8px"><button class="linkbtn" type="button" data-rep="${o.id}" style="font-size:14px">${t("report")}</button></p>`;
  const rev = C.googleReviewUrl && o.id === S.revFor ? `<div class="rev">⭐ ${t("revAsk")} <a href="${esc(C.googleReviewUrl)}" target="_blank" rel="noopener">${t("revBtn")}</a></div>` : "";
  return `<div class="ord"><div class="t"><b>#${o.id} · <span class="num">${fmt(o.total)}</span></b><span class="chip ${chipCls(o.status)}">${t("st_" + o.status)}${o.status === "delivered" ? " ✓" : ""}</span></div>
    <p>${esc((o.items || []).map(i => `${i.name}${i.opt ? " (" + i.opt + ")" : ""} × ${i.qty}`).join(", "))}</p><p>${esc(when)}</p>${track}${msg}${orderExtras(o)}${rev}<p style="margin-top:8px">${orderAgainBtn(o)}</p>${rep}</div>`;
}
function orderAgainBtn(o) {
  return o.status === "delivered" || o.status === "cancelled" ? `<button class="linkbtn" type="button" data-g-reorder-o="${o.id}" style="font-size:14px">🔁 ${L("Order again", "दोबारा ऑर्डर")}</button>` : "";
}
async function sendHelp() {
  const v = ($("#hpMsg")?.value || "").trim(), oid = Number($("#hpOrder")?.value || 0) || null;
  if (v.length < 5) return setErr("fHelp", t("reportShort"));
  const btn = $("[data-help-send]"); btn.disabled = true;
  const { error } = await sb.rpc("submit_complaint", { p_order: oid, p_message: v });
  if (error) { setErr("fHelp", errText(error)); btn.disabled = false; return; }
  toast(t("reportOk")); S.accTab = "home"; renderAccount();
}
async function sendReport(id) {
  const v = ($("#repText")?.value || "").trim();
  if (v.length < 5) { $("#repErr").textContent = t("reportShort"); return; }
  const { error } = await sb.rpc("submit_complaint", { p_order: id, p_message: v });
  if (error) { $("#repErr").textContent = errText(error); return; }
  S.reportFor = null; toast(t("reportOk")); renderAccount();
}
function memberHTML() {
  const v = S.topAmt || "";
  return `<div class="box tp"><h5>${t("tpTitle")}</h5><p class="tp-sub">${t("tpSub")}</p>
    <div class="f" id="fTop"><label for="tpAmt">${t("tpAmt")}</label><div class="tp-in"><span>₹</span><input id="tpAmt" inputmode="numeric" maxlength="5" placeholder="100" value="${esc(String(v))}" autocomplete="off"></div><span class="err"></span></div>
    <div class="tp-chips">${[100, 200, 500, 1000, 2000].map(n => `<button type="button" data-tp-amt="${n}">+ ₹${n.toLocaleString("en-IN")}</button>`).join("")}</div>
    <button class="btn btn-p btn-block wl-add" type="button" id="topupPay">${t("tpPay")}</button>
    <p class="tp-note">🔒 ${t("tpSecure")}</p></div>
    <p class="msg"><a class="linkbtn" href="membership.html">${t("memTerms")}</a></p>`;
}
function topAmt() { return Math.round(Number(($("#tpAmt")?.value || "").replace(/\D/g, ""))) || 0; }
let topping = false;
document.addEventListener("input", e => { if (e.target && e.target.id === "tpAmt") { e.target.value = e.target.value.replace(/\D/g, ""); S.topAmt = e.target.value; } });
async function startTopup() {
  const amt = topAmt();
  if (amt < 100) return setErr("fTop", t("tpMin"));
  if (amt > 50000) return setErr("fTop", t("tpMax"));
  setErr("fTop", ""); if (topping) return; topping = true;
  const btn = $("#topupPay"); btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${t("payOpening")}`;
  const reset = () => { topping = false; const b = $("#topupPay"); if (b) { b.disabled = false; b.textContent = t("tpPay"); } };
  try {
    if (!C.razorpay) throw new Error("PAYMENT_NOT_CONFIGURED");
    const [d] = await Promise.all([fnCall("wallet-topup", { action: "start", amount: amt }), loadRazorpay()]);
    const rz = new window.Razorpay({
      key: d.key, order_id: d.rzp_order_id, amount: d.amount, currency: "INR",
      name: "Annadata Fresh Mart", description: t("tpDesc", { n: amt.toLocaleString("en-IN") }),
      image: new URL("assets/icon-192.png", location.href).href,
      prefill: { name: d.name || "", contact: d.phone || "", email: d.email || "" },
      notes: { annadata_topup: String(d.topup_id) }, theme: { color: "#1F4D2B" },
      handler: async r => {
        try { await fnCall("wallet-topup", { action: "verify", topup_id: d.topup_id, ...r }); toast(t("tpDone", { n: amt.toLocaleString("en-IN") })); S.memPlan = null; S.topAmt = ""; S.accTab = "wallet"; S.rw = null; loadAccount(true); refreshRewardsQuiet && refreshRewardsQuiet(); }
        catch { toast(t("payVerifyErr")); }
        reset();
      },
      modal: { ondismiss: () => { reset(); toast(t("payCancelled")); } }
    });
    rz.on("payment.failed", () => toast(t("payFailed")));
    rz.open();
  } catch (e) {
    reset();
    const c = e.code || e.message || "";
    setErr("fTop", c === "PAYMENT_NOT_CONFIGURED" ? t("tpOff") : c === "TOO_MANY" ? t("errRate") : c === "RZP_LOAD" || !navigator.onLine ? t("errNet") : t("payStartErr"));
  }
}
async function saveProfile() {
  const phone = $("#pPhone").value.replace(/\D/g, "");
  if (phone && !/^[6-9]\d{9}$/.test(phone)) return setErr("fPPhone", t("errPhone"));
  const btn = $("#profSave"); btn.disabled = true;
  const upd = { full_name: $("#pName").value.trim() || null, phone: phone || null, address: $("#pAddr").value.trim() || null, landmark: $("#pLand").value.trim() || null };
  try { const { error } = await sb.from("profiles").update(upd).eq("id", S.session.user.id); if (error) throw error; Object.assign(S.profile, upd); toast(t("saved")); renderAccount(); }
  catch (e) { toast(errText(e)); btn.disabled = false; }
}

/* ---------------- story ---------------- */
function renderTimeline() {
  $("#timeline").innerHTML = window.TIMELINE.map(it => { const y = typeof it.y === "object" ? it.y[S.lang] : it.y; const [h, p] = it[S.lang]; return `<li><span class="y">${esc(y)}</span><h4>${esc(h)}</h4><p>${esc(p)}</p></li>`; }).join("");
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { root: $("#story"), threshold: .2 });
  $$("#timeline li").forEach(li => io.observe(li));
}
function openStory() {
  renderTimeline();
  const st = $("#story"); st.classList.add("open"); st.setAttribute("aria-hidden", "false"); st.scrollTop = 0;
  document.body.classList.add("lock"); renderCartUI();

  if (location.hash !== "#story") history.pushState({ story: 1 }, "", "#story");
  setTimeout(() => st.querySelector(".x").focus({ preventScroll: true }), 50);
}
function closeStory(fromPop) {
  const st = $("#story"); if (!st.classList.contains("open")) return;
  st.classList.remove("open"); st.setAttribute("aria-hidden", "true");
  if (!layers.length) document.body.classList.remove("lock");
  renderCartUI();
  if (!fromPop && location.hash === "#story") history.back();
}

/* ---------------- product photos, product page, recipes ---------------- */
const PI = id => (window.PINFO || {})[id];
function pic(p, cls = "", w = 300, lazy = true) {
  const info = PI(p.id), alt = esc(pname(p));
  if (!info) return `<img src="assets/${esc(p.image || "logo-badge.png")}" alt="${alt}" ${lazy ? 'loading="lazy"' : ""} width="${w}" height="${w}"${cls ? ` class="${cls}"` : ""}>`;
  return `<picture><source type="image/webp" srcset="assets/products/${info.img}-400.webp?v=3 400w, assets/products/${info.img}.webp?v=3 800w" sizes="${w > 300 ? "100vw" : "(max-width: 600px) 45vw, 200px"}"><img src="assets/products/${info.img}.jpg?v=3" alt="${alt}" ${lazy ? 'loading="lazy" decoding="async"' : ""} width="${w}" height="${w}"${cls ? ` class="${cls}"` : ""}></picture>`;
}
const imgSrc = p => PI(p.id) ? `assets/products/${PI(p.id).img}-400.webp?v=3` : `assets/${p.image}?v=3`;
S.pdp = null; S.pdpOpt = {};
function openPdp(id, push = true) {
  const p = S.products.find(x => x.id === id); if (!p) return;
  closeRecipeView();
  S.pdp = id; S.pdpRecipe = null;
  const el = $("#pdp"); el.classList.add("open"); el.setAttribute("aria-hidden", "false");
  document.body.classList.add("lock"); renderCartUI();
  renderPdp(); el.scrollTop = 0;
  if (push && location.hash !== "#p/" + id) history.pushState({ pdp: id }, "", "#p/" + id);
  track("view_item", p.name_en);
}
function closeRecipeView() { S.pdpRecipe = null; }
function closePdp(fromPop) {
  const el = $("#pdp"); if (!el.classList.contains("open")) return;
  el.classList.remove("open"); el.setAttribute("aria-hidden", "true"); S.pdp = null; S.pdpRecipe = null;
  if (!layers.length && !$("#story").classList.contains("open")) document.body.classList.remove("lock");
  renderCartUI();
  if (!fromPop && /^#[pr]\//.test(location.hash)) history.back();
}
function pdpBtn(p) {
  if (p.oos) return notifyBtn(p, true);
  const o = (S.pdpOpt[p.id] && p.options.find(x => x.k === S.pdpOpt[p.id])) || defOpt(p);
  const key = p.id + "|" + o.k, q = S.cart[key] || 0;
  return q ? `<div class="stp big"><button type="button" data-dec="${key}" aria-label="−">−</button><span class="num">${q}</span><button type="button" data-inc="${key}" aria-label="+">+</button></div>`
    : `<button type="button" class="btn btn-p addbig" data-addkey="${key}">${t("add")}</button>`;
}
function renderPdp() {
  const box = $("#pdpBody"); if (!box || !S.pdp) return;
  if (S.pdpRecipe) return renderRecipe();
  const p = S.products.find(x => x.id === S.pdp); if (!p) return;
  const info = PI(p.id), L = info ? info[S.lang] || info.en : null;
  const o = (S.pdpOpt[p.id] && p.options.find(x => x.k === S.pdpOpt[p.id])) || defOpt(p);
  const off = p.oos ? 0 : pct(o);
  const opts = p.oos ? `<p class="oos-note">${S.lang === "hi" ? "अभी स्टॉक ख़त्म है। “मुझे बताएं” दबाएँ, वापस आते ही ईमेल कर देंगे।" : "Out of stock right now. Tap “Notify me” and we'll email you when it's back."}</p>` : p.options.map(x => { const xo = pct(x); return `<button type="button" class="sz${x.k === o.k ? " on" : ""}" data-pdopt="${p.id}|${x.k}"><b>${esc(oname(x))}</b><span class="num">${fmt(x.price)}${x.mrp > x.price ? ` <s>${fmt(x.mrp)}</s>` : ""}</span>${xo ? `<em>${xo}% ${t("off")}</em>` : ""}</button>`; }).join("");
  const nut = info ? `<h4>${t("pdNut")}</h4><div class="nut"><div><b>${info.nut.kcal}</b><span>${t("kcal")}</span></div><div><b>${info.nut.p} g</b><span>${t("protein")}</span></div><div><b>${info.nut.f} g</b><span>${t("fat")}</span></div><div><b>${info.nut.c} g</b><span>${t("carbs")}</span></div></div>` : "";
  const sim = S.products.filter(x => x.id !== p.id && (PI(x.id)?.kind === info?.kind || x.category === p.category)).concat(S.products.filter(x => x.id !== p.id)).filter((x, i, a) => a.indexOf(x) === i && !x.oos).slice(0, 8);
  const recs = (window.RECIPES || []).filter(r => info && r.kind === info.kind);
  box.innerHTML = `<div class="pd"><div class="pd-top">
    <div class="pd-gal"><div class="pd-img">${pic(p, "", 800, false)}${off ? `<span class="rib">${off}%<br>${t("off")}</span>` : ""}${p.farm ? `<span class="farm"><svg class="i"><use href="#leaf"/></svg>${t("ourFarm")}</span>` : ""}</div></div>
    <div class="pd-info">
      <nav class="crumb"><a href="#" data-close-pdp>${t("pdHome")}</a> / <a href="#" data-close-pdp data-goto-shop>${t("pdVeg")}</a> / <span>${esc(pname(p))}</span></nav>
      <h1>${esc(pname(p))}</h1>
      <span class="eta"><svg class="i"><use href="#clock"/></svg>${esc(slotShort())}</span>
      <div class="pd-price"><b class="num">${fmt(o.price)}</b>${o.mrp > o.price ? `<span>MRP <s class="num">${fmt(o.mrp)}</s></span>` : ""}${off ? `<em>${off}% ${t("off")}</em>` : ""}<small>${esc(oname(o))}</small></div>
      <h4>${t("pdSize")}</h4><div class="szs">${opts}</div>
      <div class="pd-add">${pdpBtn(p)}</div>
      <div class="why"><h3>${t("pdWhy")}</h3>
        <div><span class="wi"><svg class="i"><use href="#clock"/></svg></span><p><b>${t("w1b")}</b>${t("w1")}</p></div>
        <div><span class="wi"><svg class="i"><use href="#leaf"/></svg></span><p><b>${t("w2b")}</b>${t("w2")}</p></div>
        <div><span class="wi"><svg class="i"><use href="#wallet"/></svg></span><p><b>${t("w3b")}</b>${t("w3")}</p></div>
      </div>
    </div></div>
    ${L ? `<div class="pd-det"><h3>${t("pdDetails")}</h3><h4>${t("pdAbout")}</h4><p>${esc(L.about)}</p><h4>${t("pdUse")}</h4><p>${esc(L.use)}</p><h4>${t("pdKeep")}</h4><p>${esc(L.keep)}</p>${nut}</div>` : ""}
    ${sim.length ? `<div class="pd-row"><h3>${t("pdSimilar")}</h3><div class="hscroll">${sim.map(cardHTML).join("")}</div></div>` : ""}
    ${recs.length ? `<div class="pd-row"><h3>${t("pdRecipes")}</h3><div class="hscroll recs">${recs.map(r => { const R = r[S.lang] || r.en; return `<a class="rc" href="#r/${r.id}" data-recipe="${r.id}"><picture><source type="image/webp" srcset="assets/products/${r.img}.webp"><img src="assets/products/${r.img}.jpg" alt="" loading="lazy" width="600" height="400"></picture><b>${esc(R.t)}</b><small>${r.time} ${t("rcMin")}</small></a>`; }).join("")}</div></div>` : ""}
  </div>`;
}
function openRecipe(rid, push = true) {
  const r = (window.RECIPES || []).find(x => x.id === rid); if (!r) return;
  if (!S.pdp) { const p = S.products.find(x => PI(x.id)?.kind === r.kind); if (!p) return; openPdp(p.id, false); }
  S.pdpRecipe = rid; renderRecipe(); $("#pdp").scrollTop = 0;
  if (push) history.pushState({ recipe: rid }, "", "#r/" + rid);
  track("view_recipe", rid);
}
function renderRecipe() {
  const r = (window.RECIPES || []).find(x => x.id === S.pdpRecipe); if (!r) return;
  const R = r[S.lang] || r.en;
  const prods = S.products.filter(x => PI(x.id)?.kind === r.kind).slice(0, 6);
  $("#pdpBody").innerHTML = `<div class="rcp">
    <div class="rcp-head"><div><h1>${esc(R.t)}</h1><p>${esc(R.d)}</p>
      <div class="rstats"><div><b>${r.time} ${t("rcMin")}</b><span>${t("rcTime")}</span></div><div><b>${r.serves}</b><span>${t("rcServes")}</span></div></div></div>
      <picture><source type="image/webp" srcset="assets/products/${r.img}.webp"><img src="assets/products/${r.img}.jpg" alt="${esc(R.t)}" width="1200" height="800"></picture></div>
    <div class="rcp-body"><div><h3>${t("rcIng")}</h3><ul>${R.ing.map(i => `<li>${esc(i)}</li>`).join("")}</ul></div>
      <div><h3>${t("rcSteps")}</h3><ol>${R.st.map(i => `<li>${esc(i)}</li>`).join("")}</ol></div></div>
    ${prods.length ? `<div class="pd-row"><h3>${t("rcShop")}</h3><div class="hscroll">${prods.map(cardHTML).join("")}</div></div>` : ""}
  </div>`;
}
function routeHash() {
  const h = location.hash;
  if (h.startsWith("#p/")) openPdp(decodeURIComponent(h.slice(3)), false);
  else if (h.startsWith("#r/")) openRecipe(decodeURIComponent(h.slice(3)), false);
  else closePdp(true);
}

/* ---------------- 3D hero stage ---------------- */
function initStage() {
  const orbit = $("#orbit"), stage = $("#stage"), st3d = $("#st3d"); if (!orbit || !stage) return;
  const ids = ["zy", "cn", "ch", "zg", "pw", "ck", "co"];
  const pick = ids.map(id => S.products.find(p => p.id === id)).filter(Boolean);
  if (!pick.length || orbit.childElementCount) return;
  orbit.innerHTML = pick.map((p, i) => `<span class="orb" style="--i:${i}">${pic(p, "", 240, false)}</span>`).join("");
  const items = $$(".orb", orbit), n = items.length;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let a = 0, last = performance.now(), run = true, tx = 0, ty = 0, cx = 0, cy = 0;
  function place() {
    const W = stage.clientWidth, H = stage.clientHeight, Rx = W * .4, Ry = H * .16, oy = H * (innerWidth > 900 ? .4 : .5);
    items.forEach((el, i) => {
      const th = a + i * Math.PI * 2 / n, s = Math.sin(th), c = Math.cos(th);
      const k = (s + 1) / 2, sc = .55 + .45 * k;
      el.style.transform = `translate(-50%,-50%) translate(${(c * Rx).toFixed(1)}px,${(oy + s * Ry - H / 2).toFixed(1)}px) scale(${sc.toFixed(3)})`;
      el.style.zIndex = s > -0.05 ? 30 + Math.round(k * 20) : Math.round(k * 9);
      el.style.opacity = (.55 + .45 * k).toFixed(2);
    });
    cx += (tx - cx) * .06; cy += (ty - cy) * .06;
    st3d.style.transform = `rotateX(${(cy * -6).toFixed(2)}deg) rotateY(${(cx * 8).toFixed(2)}deg)`;
  }
  function tick(now) {
    const dt = Math.min(64, now - last); last = now;
    if (!reduce) a += dt * (Math.PI * 2 / 26000);
    place(); if (run && !reduce) requestAnimationFrame(tick);
  }
  place();
  if (reduce) return;
  new IntersectionObserver(es => { const v = es[0].isIntersecting; if (v && !run) { run = true; last = performance.now(); requestAnimationFrame(tick); } run = v; }).observe(stage);
  document.addEventListener("visibilitychange", () => { if (document.hidden) run = false; else if (!run) { run = true; last = performance.now(); requestAnimationFrame(tick); } });
  stage.addEventListener("pointermove", e => { const r = stage.getBoundingClientRect(); tx = (e.clientX - r.left) / r.width - .5; ty = (e.clientY - r.top) / r.height - .5; });
  stage.addEventListener("pointerleave", () => { tx = 0; ty = 0; });
  requestAnimationFrame(tick);
  stage.classList.add("live");
}
function splitHero() {
  const h = $("#heroH1"); if (!h) return; let i = 0;
  const wrap = node => { if (node.nodeType === 3) { const f = document.createDocumentFragment(); node.textContent.split(/(\s+)/).forEach(w => { if (!w) return; if (/^\s+$/.test(w)) f.append(w); else { const s = document.createElement("span"); s.className = "w"; s.style.setProperty("--d", (i++ * 70) + "ms"); s.textContent = w; f.append(s); } }); node.replaceWith(f); } else [...node.childNodes].forEach(wrap); };
  [...h.childNodes].forEach(wrap); h.classList.add("split");
}

/* ---------------- home top: festival banner, category chips, combo offers ---------------- */
const THEMES = {
  winter: { fx: ["❄", "❅", "❆"], tag: { en: "❄ Winter special", hi: "❄ सर्दी स्पेशल" } },
  newyear: { fx: ["✨", "🎉", "⭐"], tag: { en: "✨ Happy New Year", hi: "✨ नया साल मुबारक" } },
  sankranti: { fx: ["🪁", "🪁", "☀"], tag: { en: "🪁 Makar Sankranti", hi: "🪁 मकर संक्रांति" } },
  holi: { fx: ["🟣", "🟡", "🔴", "🟢", "🔵"], tag: { en: "🎨 Happy Holi", hi: "🎨 होली मुबारक" } },
  diwali: { fx: ["✨", "🪔", "✨"], up: true, tag: { en: "🪔 Happy Diwali", hi: "🪔 शुभ दीपावली" } },
  summer: { fx: ["☀", "🍉", "🥒"], tag: { en: "☀ Summer fresh", hi: "☀ गर्मी स्पेशल" } },
  farm: { fx: ["🍃", "🌿", "🍃"], tag: { en: "🌱 From our farm", hi: "🌱 हमारे खेत से" } }
};
const PRIZES = [["MONTH_VEG", 2], ["WEEK_VEG", 3], ["W500", 5], ["W100", 90], ["DHANIYA", 200], ["OFF50", 150], ["BAG", 50]];
const PRIZE_EMOJI = { MONTH_VEG: "🏆", WEEK_VEG: "🥬", W500: "💰", W100: "💵", DHANIYA: "🌿", OFF50: "🏷️", BAG: "🛍️" };
S.home = store.get("af_home", null); S.rw = null; S.offers = [];
async function loadStorefront() {
  if (sb) try { const { data } = await sb.rpc("storefront"); if (data) { S.home = data; store.set("af_home", data); } } catch {}
  S.homeDone = true;
  renderHomeTop();
}
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function pickBanner() {
  const h = (S.home && S.home.home) || {};
  const list = Array.isArray(h.banners) ? h.banners : h.banner ? [{ ...h.banner, theme: h.theme }] : [];
  const d = todayStr();
  return list.find(b => b.from && b.to && b.from <= d && d <= b.to) || list.find(b => !b.from && !b.to) || null;
}
/* ---- winter banner: animated snowman greeting + swaying trees + leaves in the wind ---- */
function winterScene(fest, lang, name) {
  if (fest.querySelector(".wscene")) return winterGreet(fest, lang, name);
  const tree = (cls) => `<svg class="wtree ${cls}" viewBox="-30 -66 60 96" aria-hidden="true"><defs><linearGradient id="tg${cls}" x1="0" x2="1"><stop offset="0" stop-color="#1d5a4a"/><stop offset="1" stop-color="#123c35"/></linearGradient></defs>
    <rect x="-3.5" y="16" width="7" height="12" rx="1.5" fill="#4a3226"/>
    <g class="sway"><path d="M0-62 L15-30 H8 L22-6 H11 L27 18 H-27 L-11-6 H-22 L-8-30 H-15Z" fill="url(#tg${cls})"/>
    <path d="M0-62 L9-43 L3-41 L0-46 L-4-40 L-9-43Z M-8-30 L8-30 L13-21 L5-23 L0-19 L-6-23 L-13-21Z M-11-6 L11-6 L17 4 L7 1 L0 6 L-8 1 L-17 4Z" fill="#fff" opacity=".95"/></g></svg>`;
  const LC = ["#C8812E", "#A9561F", "#E2A93B", "#B9692A", "#7FA040", "#D48A2C"];
  const leaf = c => `<svg viewBox="0 0 24 14"><path d="M1 7 C6 0 16 0 23 7 C16 14 6 14 1 7Z" fill="${c}"/><path d="M2 7 H21" stroke="rgba(0,0,0,.28)" stroke-width="1"/></svg>`;
  const leaves = Array.from({ length: 14 }, (_, i) => `<span class="wleaf" style="top:${(8 + Math.random() * 62).toFixed(0)}%;animation-duration:${(6 + Math.random() * 5).toFixed(1)}s;animation-delay:-${(Math.random() * 10).toFixed(1)}s;--s:${(0.7 + Math.random() * 0.6).toFixed(2)}"><i style="animation-duration:${(0.9 + Math.random() * 0.9).toFixed(2)}s">${leaf(LC[i % LC.length])}</i></span>`).join("");
  const gusts = [18, 44, 70].map((t, i) => `<b class="wgust" style="top:${t}%;animation-delay:-${i * 1.7}s"></b>`).join("");
  const hi = lang === "hi";
  const guy = `<div class="snowguy" aria-hidden="true">
   <div class="sg-bub"><b></b><span>${hi ? "ठंड आ गई, गरम सब्ज़ी बनाओ 🍲" : "It's cold! Cook something warm 🍲"}</span></div>
   <svg viewBox="0 0 120 150">
    <defs>
     <radialGradient id="sgB" cx=".38" cy=".32" r=".75"><stop offset="0" stop-color="#fff"/><stop offset=".65" stop-color="#eef6fc"/><stop offset="1" stop-color="#b9d3e6"/></radialGradient>
     <linearGradient id="sgS" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3B8FE0"/><stop offset="1" stop-color="#1F5FB0"/></linearGradient>
     <linearGradient id="sgN" x1="0" x2="1"><stop offset="0" stop-color="#FF9A3C"/><stop offset="1" stop-color="#E96A12"/></linearGradient>
    </defs>
    <ellipse cx="60" cy="144" rx="38" ry="5" fill="rgba(20,50,80,.25)"/>
    <g class="sg-armL"><path d="M30 92 L8 78 M14 82 L6 86 M12 80 L10 72" stroke="#6b4426" stroke-width="3.2" stroke-linecap="round" fill="none"/></g>
    <g class="sg-armR"><path d="M90 92 L112 74 M106 78 L114 82 M108 77 L108 68" stroke="#6b4426" stroke-width="3.2" stroke-linecap="round" fill="none"/></g>
    <circle cx="60" cy="112" r="32" fill="url(#sgB)"/>
    <circle cx="60" cy="104" r="2.6" fill="#24384a"/><circle cx="60" cy="118" r="2.6" fill="#24384a"/>
    <g class="sg-head">
     <circle cx="60" cy="58" r="25" fill="url(#sgB)"/>
     <g class="sg-eyes"><ellipse cx="51" cy="54" rx="3.2" ry="3.8" fill="#1d2b38"/><ellipse cx="69" cy="54" rx="3.2" ry="3.8" fill="#1d2b38"/><circle cx="52.2" cy="52.6" r="1.1" fill="#fff"/><circle cx="70.2" cy="52.6" r="1.1" fill="#fff"/></g>
     <ellipse cx="45" cy="64" rx="4.5" ry="2.8" fill="#FF8FA3" opacity=".55"/><ellipse cx="75" cy="64" rx="4.5" ry="2.8" fill="#FF8FA3" opacity=".55"/>
     <path d="M59 58 L79 62 L59 63 Z" fill="url(#sgN)"/>
     <path class="sg-mouth" d="M51 68 Q60 71 69 68" stroke="#1d2b38" stroke-width="2.4" stroke-linecap="round" fill="#7a2230">
      <animate attributeName="d" dur="6s" repeatCount="indefinite" keyTimes="0;.08;.16;.6;.7;1" values="M51 68 Q60 71 69 68;M48 66 Q60 80 72 66;M48 66 Q60 80 72 66;M48 66 Q60 80 72 66;M51 68 Q60 71 69 68;M51 68 Q60 71 69 68"/>
     </path>
     <g class="sg-hat"><rect x="38" y="30" width="44" height="6" rx="3" fill="#24384a"/><rect x="45" y="10" width="30" height="22" rx="3" fill="#2d4459"/><rect x="45" y="24" width="30" height="5" fill="#E2453A"/></g>
    </g>
    <path d="M38 80 Q60 90 82 80 L82 88 Q60 97 38 88Z" fill="url(#sgS)"/>
    <g class="sg-tail"><path d="M70 86 L80 112 L70 114 L64 90Z" fill="url(#sgS)"/><path d="M71 106 L80 112 M69 109 L77 115" stroke="#9cc8f5" stroke-width="1.4"/></g>
   </svg>
   <i class="sg-puff"></i><i class="sg-puff p2"></i>
  </div>`;
  const sc = document.createElement("div");
  sc.className = "wscene"; sc.setAttribute("aria-hidden", "true");
  sc.innerHTML = tree("t1") + tree("t2") + tree("t3") + gusts + leaves;
  fest.appendChild(sc);
  fest.insertAdjacentHTML("beforeend", guy);
  winterGreet(fest, lang, name);
}
/* "Ram Ram sa, Devansh ji!" when we know the customer's name (first word of profile name only) */
function winterGreet(fest, lang, name) {
  const b = fest.querySelector(".sg-bub b"); if (!b) return;
  const n = String(name || "").trim().split(/\s+/)[0].replace(/[^\p{L}\p{M}.'-]/gu, "").slice(0, 14);
  const hi = lang === "hi";
  const sp = fest.querySelector(".sg-bub span"); if (sp) sp.textContent = hi ? "ठंड आ गई, गरम सब्ज़ी बनाओ 🍲" : "It's cold! Cook something warm 🍲";
  b.textContent = n ? (hi ? `राम राम सा, ${n} जी! 🙏` : `Ram Ram sa, ${n} ji! 🙏`) : (hi ? "राम राम सा! 🙏" : "Ram Ram sa! 🙏");
}

const festName = () => (S.profile && S.profile.full_name) || "";
function renderHomeTop() {
  const fest = $("#fest"); if (!fest) return;
  // first visit, banner data not here yet: show a shimmer, never the old fallback design
  if (!S.home && !S.homeDone) { fest.className = "fest skel"; renderChips(); renderOffers(); renderScratchStrip(); renderReorder(); renderCook(); return; }
  const b = pickBanner() || { theme: "farm", en_title: "Fresh every morning", hi_title: "हर सुबह ताज़ा", en_sub: t("heroLead"), hi_sub: t("heroLead") };
  const key = THEMES[b.theme] ? b.theme : "farm", th = THEMES[key];
  fest.className = "fest t-" + key;
  $("#festTag").textContent = b[S.lang + "_tag"] || th.tag[S.lang];
  $("#festTitle").textContent = b[S.lang + "_title"] || b.en_title || "";
  $("#festSub").textContent = b[S.lang + "_sub"] || b.en_sub || "";
  $("#festCta").textContent = b[S.lang + "_cta"] || b.en_cta || t("heroShop");
  const fx = $("#fest .fx");
  if (fx.dataset.k !== key && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    fx.dataset.k = key; fx.className = "fx" + (th.up ? " up" : "");
    fx.innerHTML = Array.from({ length: 16 }, (_, i) => `<i style="left:${(i * 6.3 + Math.random() * 4).toFixed(1)}%;font-size:${(12 + Math.random() * 16).toFixed(0)}px;animation-duration:${(7 + Math.random() * 7).toFixed(1)}s;animation-delay:-${(Math.random() * 12).toFixed(1)}s">${th.fx[i % th.fx.length]}</i>`).join("");
  }
  if (key === "winter") winterScene(fest, S.lang, festName());
  else fest.querySelectorAll(".wscene,.snowguy").forEach(e => e.remove());
  const ids = (b.pics && b.pics.length ? b.pics : ["gj", "mr", "gb"]);
  const ps = ids.map(id => S.products.find(p => p.id === id)).filter(Boolean).slice(0, 3);
  $("#festPics").innerHTML = ps.map(p => `<img src="${imgSrc(p)}" alt="" width="200" height="200">`).join("");
  renderChips(); renderOffers(); renderScratchStrip(); renderReorder(); renderCook();
}
function renderChips() {
  const el = $("#chipRow"); if (!el) return;
  const cnt = id => id === "all" ? S.products.length : id === "farm" ? S.products.filter(p => p.farm).length : S.products.filter(p => p.category === id).length;
  const sc = S.home && S.home.scratch && S.home.scratch.active ? `<button type="button" class="chip2" data-scr-info><span class="im e">🎁</span>${t("chipScratch")}</button>` : "";
  el.innerHTML = sc + window.CATS.filter(c => cnt(c.id) > 0).map(c => `<button type="button" class="chip2" data-cat="${c.id}"><span class="im"><img src="assets/${c.img}?v=3" alt="" loading="lazy" width="72" height="72"></span>${esc(c[S.lang])}</button>`).join("");
}
function offerInfo(of) {
  let price = 0, mrp = 0; const lines = [];
  for (const it of of.items || []) {
    const key = it.id + "|" + it.opt, info = lineInfo(key), qty = Math.max(1, +it.qty || 1);
    if (!info) return null;
    price += info.o.price * qty; mrp += (info.o.mrp || info.o.price) * qty; lines.push({ key, qty, p: info.p });
  }
  return lines.length ? { price, mrp, lines } : null;
}
function renderOffers() {
  const row = $("#ofrRow"); if (!row) return;
  S.offers = ((S.home && S.home.home && S.home.home.offers) || []).map(o => ({ o, i: offerInfo(o) })).filter(x => x.i);
  $("#ofrHd").hidden = !S.offers.length;
  row.innerHTML = S.offers.map(({ o, i }, n) => {
    const inCart = i.lines.every(l => (S.cart[l.key] || 0) >= l.qty);
    return `<article class="oc c-${esc(o.color || "orange")}"><h3>${esc(o[S.lang] || o.en)}</h3><p>${esc(o[S.lang + "_sub"] || o.en_sub || "")}</p>
      <div class="ims">${i.lines.slice(0, 3).map(l => `<img src="${imgSrc(l.p)}" alt="" loading="lazy" width="120" height="120">`).join("")}</div>
      <button type="button" class="ob${inCart ? " ok" : ""}" data-combo="${n}">${inCart ? t("comboIn") : t("addCombo", { n: i.price.toLocaleString("en-IN") })}${!inCart && i.mrp > i.price ? `<s>${fmt(i.mrp)}</s>` : ""}</button></article>`;
  }).join("");
}
function addCombo(n) {
  const x = S.offers[n]; if (!x) return;
  if (x.i.lines.every(l => (S.cart[l.key] || 0) >= l.qty)) return openCart("cart");
  for (const l of x.i.lines) S.cart[l.key] = Math.min(50, (S.cart[l.key] || 0) + l.qty);
  saveCart(); renderGrid(); renderCartUI(); renderOffers();
  const bar = $("#mbar"); bar.classList.remove("bump"); void bar.offsetWidth; bar.classList.add("bump");
  toast(t("comboAdded")); track("add_combo", x.o.en);
}

/* ---------------- scratch & win ---------------- */
const daysLeft = d => Math.max(0, Math.ceil((new Date(d) - Date.now()) / 864e5));
const prizeNote = p => t("pn_" + p);
const strip = (gi, b, sm, btn) => `<span class="gi">${gi}</span><div class="st"><b>${b}</b><small>${sm}</small></div>${btn}`;
async function loadRewards() {
  if (!S.session || !sb) { S.rw = null; renderScratchStrip(); return; }
  try { const { data, error } = await sb.rpc("my_rewards"); if (error) throw error; S.rw = data; } catch (e) { console.warn("rewards", e); }
  if (S.profile && S.rw) S.profile.balance = S.rw.wallet;
  renderScratchStrip();
  if (S.rw && S.rw.can_claim) return claimCard();
  if (S.rw && S.rw.card && !S.rw.card.scratched && !ss.get("af_sc_pop")) { ss.set("af_sc_pop", "1"); setTimeout(() => { if (!layers.length) openScratch(); }, 900); }
}
async function claimCard() {
  try {
    const { error } = await sb.rpc("claim_scratch_card"); if (error) throw error;
    const { data } = await sb.rpc("my_rewards"); if (data) S.rw = data;
    renderScratchStrip(); track("card_claimed");
    if (!ss.get("af_sc_pop")) { ss.set("af_sc_pop", "1"); setTimeout(() => { if (!layers.length) openScratch(); }, 700); }
  } catch (e) { console.warn("claim", e); }
}
function renderScratchStrip() {
  updateWalletChip();
  const el = $("#scrStrip"); if (!el) return;
  const cfg = S.home && S.home.scratch, rw = S.rw, info = `<button class="lk" type="button" data-scr-info>${t("scHow")}</button>`;
  let html = "";
  if (rw && rw.card) {
    html = !rw.card.scratched
      ? strip("🎁", t("scReady"), t("scReadySub"), `<button class="btn" type="button" data-scr-open>${t("scBtn")}</button>`)
      : strip(PRIZE_EMOJI[rw.card.prize] || "🏆", t("scWon", { p: esc(rw.card["label_" + S.lang] || rw.card.label_en) }), `${t("scCardNo", { n: rw.card.card_no })} · ${prizeNote(rw.card.prize)}`, `<button class="btn" type="button" data-scr-share>📤 ${t("scShare")}</button>`);
  } else if (cfg && cfg.active && cfg.left > 0) {
    if (rw && rw.window_open && !rw.phone_used) {
      const pc = Math.min(100, Math.round(rw.progress * 100 / rw.need));
      html = strip("🎁", t("scProgTitle"), t("scProg", { p: rw.progress.toLocaleString("en-IN"), n: rw.need.toLocaleString("en-IN"), d: daysLeft(rw.deadline) }) + ` · ${info}<span class="bar" style="display:block"><i style="width:${pc}%"></i></span>`, `<button class="btn" type="button" data-goto-shop2>${t("scShop")}</button>`);
    } else if (!S.session) html = strip("🎁", t("scGuestTitle", { n: cfg.left }), t("scGuestSub", { n: cfg.need }) + " " + info, `<button class="btn" type="button" data-scr-start>${t("scStart")}</button>`);
  }
  el.hidden = !html; el.innerHTML = html;
}
function openOfferInfo() {
  const cfg = (S.home && S.home.scratch) || { need: 500, days: 7, left: 500 };
  $("#ofBody").innerHTML = `<div class="ofs"><p class="sub">${t("scInfoLead")}</p><ol>${t("scSteps", { n: cfg.need, d: cfg.days }).split("|").map(s => `<li>${s}</li>`).join("")}</ol>
    <table>${PRIZES.map(([p, n]) => `<tr><td>${PRIZE_EMOJI[p]} ${t("pl_" + p)}</td><td>${n} ${t("cardsWord")}</td></tr>`).join("")}</table>
    <p class="sub">${t("scLeft", { n: cfg.left ?? 500 })} · <a href="offer.html">${t("fOffer")}</a></p>
    ${S.session ? `<button class="btn btn-p btn-block" type="button" data-close data-goto-shop>${t("startShopping")}</button>` : `<button class="btn btn-p btn-block" type="button" data-scr-start>${t("scStart")}</button>`}</div>`;
  openLayer($("#offerSheet"));
}
async function openScratch() {
  if (!S.session) return openLogin();
  const body = $("#scBody");
  body.innerHTML = `<h3 id="scTitle">${t("scTitle")}</h3><p class="sc-hint"><span class="spin"></span> ${t("scWait")}</p>`;
  if (!layers.includes($("#scratchModal"))) openLayer($("#scratchModal"));
  let r;
  try { const { data, error } = await sb.rpc("reveal_scratch_card"); if (error) throw error; r = data; }
  catch (e) { body.innerHTML = `<h3 id="scTitle">${t("scTitle")}</h3><p class="msg err">${String(e?.message || "").includes("NO_CARD") ? t("scNoCard") : errText(e)}</p>`; return; }
  const already = !!(S.rw && S.rw.card && S.rw.card.scratched);
  S.lastWin = r;
  body.innerHTML = `<h3 id="scTitle">${already ? t("scYouWon") : t("scTitle")}</h3><p class="sc-hint" id="scHint">${already ? "" : t("scHint")}</p>
    <div class="scbox"><div class="scprize"><span class="em">${PRIZE_EMOJI[r.prize] || "🎁"}</span><small>${t("scYouWon")}</small><b>${esc(r["label_" + S.lang] || r.label_en)}</b><span class="no">${t("scCardNo", { n: r.card_no })}</span></div>${already ? "" : `<canvas id="scCanvas" tabindex="0" aria-label="${esc(t("scHint"))}"></canvas>`}</div>
    <div id="scAfter"${already ? "" : " hidden"}><p class="sc-note" style="font-size:15px;color:var(--ink)">${prizeNote(r.prize)}</p>
      <div class="sc-acts"><button class="btn btn-g btn-block" type="button" data-scr-share>📤 ${t("shareBtn")}</button>
      <button class="btn btn-w btn-block" type="button" data-scr-dl>${t("shareDl")}</button>
      <button class="btn btn-p btn-block" type="button" data-close data-goto-shop>${t("startShopping")}</button></div>
      <p class="sc-note">${t("scTerms")} <a href="offer.html">${t("fOffer")}</a></p></div>`;
  S.accData = null;
  if (!already) requestAnimationFrame(initScratchCanvas); else refreshRewardsQuiet();
}
function refreshRewardsQuiet() {
  sb.rpc("my_rewards").then(({ data }) => { if (data) { S.rw = data; if (S.profile) S.profile.balance = data.wallet; renderScratchStrip(); renderCartUI(); if (layers.includes($("#accDrawer"))) renderAccount(); } }, () => {});
}
function initScratchCanvas() {
  const cv = $("#scCanvas"); if (!cv) return;
  const box = cv.parentElement, dpr = Math.min(2, devicePixelRatio || 1), W = box.clientWidth, H = box.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.scale(dpr, dpr);
  const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#b8862b"); g.addColorStop(.45, "#f5d76e"); g.addColorStop(.55, "#e9c14f"); g.addColorStop(1, "#9a6f1f");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(255,255,255,.3)";
  for (let i = 0; i < 70; i++) { ctx.beginPath(); ctx.arc(Math.random() * W, Math.random() * H, Math.random() * 2.2 + .5, 0, 7); ctx.fill(); }
  ctx.fillStyle = "#4a3200"; ctx.textAlign = "center";
  ctx.font = "800 30px Mukta, sans-serif"; ctx.fillText("👆 " + t("scHere"), W / 2, H / 2 - 4);
  ctx.font = "700 15px Mukta, sans-serif"; ctx.fillText("ANNADATA FRESH MART", W / 2, H / 2 + 26);
  ctx.globalCompositeOperation = "destination-out"; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.lineWidth = Math.max(34, W / 8);
  let down = false, last = null, done = false, moves = 0;
  const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const check = () => {
    if (done) return;
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data; let clear = 0, tot = 0;
    for (let i = 3; i < d.length; i += 4 * 16) { tot++; if (d[i] < 20) clear++; }
    if (clear / tot > .5) finish();
  };
  const draw = p => { ctx.beginPath(); ctx.moveTo((last || p)[0], (last || p)[1]); ctx.lineTo(p[0] + .1, p[1] + .1); ctx.stroke(); last = p; if (++moves % 10 === 0) check(); };
  const finish = () => {
    if (done) return; done = true; cv.classList.add("gone");
    const a = $("#scAfter"); if (a) a.hidden = false; const h = $("#scHint"); if (h) h.textContent = "";
    confetti(); track("scratch", S.lastWin && S.lastWin.prize); try { navigator.vibrate && navigator.vibrate(80); } catch {}
    refreshRewardsQuiet();
  };
  cv.addEventListener("pointerdown", e => { down = true; last = null; try { cv.setPointerCapture(e.pointerId); } catch {} draw(pos(e)); });
  cv.addEventListener("pointermove", e => { if (down) draw(pos(e)); });
  const up = () => { down = false; last = null; check(); };
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  cv.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); finish(); } });
}
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = document.createElement("canvas"); c.className = "confetti"; document.body.appendChild(c);
  const x = c.getContext("2d"); c.width = innerWidth; c.height = innerHeight;
  const cols = ["#f5d76e", "#4e9a3e", "#d9468a", "#7a2a8c", "#ffffff", "#f2711c"];
  const ps = Array.from({ length: 150 }, () => ({ x: innerWidth / 2, y: innerHeight * .45, vx: (Math.random() - .5) * 14, vy: -Math.random() * 15 - 4, s: Math.random() * 7 + 4, c: cols[Math.floor(Math.random() * cols.length)], r: Math.random() * 6 }));
  const t0 = performance.now();
  (function f(now) {
    x.clearRect(0, 0, c.width, c.height);
    for (const p of ps) { p.vy += .38; p.x += p.vx; p.y += p.vy; p.r += .2; x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; x.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); x.restore(); }
    if (now - t0 < 2600) requestAnimationFrame(f); else c.remove();
  })(t0);
}
/* share my win: a story-size picture with the prize, website link and a QR code printed on it */
const shareUrl = () => new URL("./?src=winshare", location.href).href;
const shareText = r => t("shareText", { p: r["label_" + S.lang] || r.label_en, u: shareUrl() });
function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); }); }
const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
function wrapLines(x, text, max) { const out = []; let line = ""; for (const w of String(text).split(" ")) { const tt = line ? line + " " + w : w; if (x.measureText(tt).width > max && line) { out.push(line); line = w; } else line = tt; } if (line) out.push(line); return out; }
async function makeShareImage(r) {
  if (!window.qrcode) await loadScript("assets/qr.js").catch(() => {});
  try { await document.fonts.ready; } catch {}
  const W = 1080, H = 1920, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#14532d"); g.addColorStop(.55, "#1f7a3f"); g.addColorStop(1, "#0f3d2a");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = "rgba(255,255,255,.08)"; for (let i = 0; i < 40; i++) { x.beginPath(); x.arc(Math.random() * W, Math.random() * H, Math.random() * 60 + 10, 0, 7); x.fill(); }
  try { const logo = await loadImg("assets/logo-badge.png"); x.save(); x.beginPath(); x.arc(W / 2, 250, 140, 0, 7); x.fillStyle = "#FBF7EE"; x.fill(); x.clip(); x.drawImage(logo, W / 2 - 130, 120, 260, 260); x.restore(); } catch {}
  x.textAlign = "center"; x.fillStyle = "#fff";
  x.font = "800 64px Mukta, sans-serif"; x.fillText(t("shImgWon"), W / 2, 500);
  x.fillStyle = "#FBF7EE"; x.beginPath(); x.roundRect ? x.roundRect(90, 560, W - 180, 520, 48) : x.rect(90, 560, W - 180, 520); x.fill();
  x.font = "160px sans-serif"; x.fillText(PRIZE_EMOJI[r.prize] || "🎁", W / 2, 760);
  x.fillStyle = "#3b1d6e"; x.font = "800 76px Mukta, sans-serif";
  wrapLines(x, r["label_" + S.lang] || r.label_en, W - 260).slice(0, 2).forEach((l, i) => x.fillText(l, W / 2, 880 + i * 84));
  x.fillStyle = "#6E7A70"; x.font = "700 40px Mukta, sans-serif"; x.fillText(t("scCardNo", { n: r.card_no }) + " · Annadata Fresh Mart", W / 2, 1040);
  x.fillStyle = "#fff"; x.font = "700 46px Mukta, sans-serif";
  wrapLines(x, t("shImgTag"), W - 200).slice(0, 2).forEach((l, i) => x.fillText(l, W / 2, 1170 + i * 56));
  if (window.qrcode) {
    const q = qrcode(0, "M"); q.addData(shareUrl()); q.make();
    const n = q.getModuleCount(), size = 380, cell = size / n, ox = (W - size) / 2, oy = 1300;
    x.fillStyle = "#fff"; x.beginPath(); x.roundRect ? x.roundRect(ox - 30, oy - 30, size + 60, size + 60, 30) : x.rect(ox - 30, oy - 30, size + 60, size + 60); x.fill();
    x.fillStyle = "#14532d";
    for (let rr = 0; rr < n; rr++) for (let cc = 0; cc < n; cc++) if (q.isDark(rr, cc)) x.fillRect(ox + cc * cell, oy + rr * cell, Math.ceil(cell), Math.ceil(cell));
  }
  x.fillStyle = "#ffe08a"; x.font = "800 44px Mukta, sans-serif"; x.fillText(t("shImgScan"), W / 2, 1780);
  x.fillStyle = "#fff"; x.font = "600 34px Mukta, sans-serif"; x.fillText(location.host + location.pathname.replace(/index\.html$/, ""), W / 2, 1840);
  return new Promise(ok => c.toBlob(ok, "image/png"));
}
async function shareWin(download) {
  const card = S.rw && S.rw.card;
  const r = S.lastWin || (card && card.scratched ? { card_no: card.card_no, prize: card.prize, label_en: card.label_en, label_hi: card.label_hi } : null);
  if (!r) return;
  toast(t("shMaking"));
  let blob = null; try { blob = await makeShareImage(r); } catch (e) { console.warn(e); }
  const text = shareText(r);
  if (!download && blob) {
    const file = new File([blob], "annadata-jeet.png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], text, title: "Annadata Fresh Mart" }); track("share_win", "image"); return; }
      catch (e) { if (e && e.name === "AbortError") return; }
    }
  }
  if (blob) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "annadata-jeet.png"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  if (!download) {
    if (navigator.share) { try { await navigator.share({ text, url: shareUrl() }); track("share_win", "text"); return; } catch (e) { if (e && e.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(text + " " + shareUrl()); toast(t("copied")); } catch {}
  }
  track("share_win", download ? "download" : "copy");
}
/* wallet + prize credit at checkout (server decides the final numbers) */
function deductions(tt) {
  const rw = S.rw;
  if (!S.session || !rw || !tt.total) return { prize: 0, wallet: 0, due: tt.total, bal: 0, credit: 0 };
  const now = Date.now();
  const credit = (rw.credits || []).filter(c => new Date(c.valid_from) <= now && new Date(c.valid_to) > now && tt.sub >= c.min_order).reduce((a, c) => a + c.remaining, 0);
  const prize = Math.min(credit, tt.total), bal = Math.max(0, rw.wallet || 0);
  const box = $("#useWallet"), useW = box ? box.checked : store.get("af_usew", true);
  const wallet = useW ? Math.min(bal, tt.total - prize) : 0;
  return { prize, wallet, due: tt.total - prize - wallet, bal, credit };
}

/* ---------------- toast ---------------- */
function toast(m) { const el = $("#toast"); el.textContent = m; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2200); }

/* ---------------- delivery addresses (Blinkit-style), wallet chip ---------------- */
const ICO = n => `<img class="ico" src="assets/ic/${n}.png" alt="" width="34" height="34" loading="lazy">`;
const AD = { list: () => store.get("af_addrs", []) || [], save: l => store.set("af_addrs", l), sel: () => store.get("af_addr_sel", null) };
const addrText = a => [a.house, a.area].filter(Boolean).join(", ");
function curAddr() { const l = AD.list(); return l.find(a => a.id === AD.sel()) || l[0] || null; }
function renderAddrHdr() {
  const a = curAddr(), lb = $("#addrLabel"), ln = $("#addrLine"); if (!lb) return;
  lb.textContent = a ? t("adL_" + (a.label || "home")).toUpperCase() : "";
  ln.textContent = a ? " - " + addrText(a) : t("adPick");
}
function updateWalletChip() {
  const el = $("#walletAmt"); if (!el) return;
  el.textContent = fmt(S.session ? (S.rw ? S.rw.wallet : (S.profile && S.profile.balance) || 0) : 0);
}
function seedAddrFromProfile() {
  const p = S.profile; if (!p || !p.address || AD.list().length) return;
  const a = { id: "a" + Date.now(), label: "home", house: p.address, area: "", landmark: p.landmark || "", name: p.full_name || "", phone: p.phone || "", pin: S.pin || null };
  AD.save([a]); store.set("af_addr_sel", a.id); renderAddrHdr();
}
function rememberAddr(o) {
  const l = AD.list(); let a = l.find(x => addrText(x) === o.address);
  if (!a) { a = { id: "a" + Date.now(), label: l.length ? "other" : "home", house: o.address, area: "", landmark: o.landmark, name: o.name, phone: o.phone, pin: S.pin || null }; l.unshift(a); }
  else Object.assign(a, { landmark: o.landmark, name: o.name, phone: o.phone, pin: S.pin || a.pin });
  AD.save(l); store.set("af_addr_sel", a.id); renderAddrHdr();
}
function selectAddr(id) {
  const a = AD.list().find(x => x.id === id); if (!a) return;
  store.set("af_addr_sel", id);
  if (a.pin) { S.pin = a.pin; store.set("af_pin", a.pin); }
  renderAddrHdr(); closeLayer($("#addrSheet")); toast(t("adSelected"));
  if (S.view === "checkout" && $("#cartDrawer").classList.contains("open")) renderDrawer();
}
function delAddr(id) {
  const l = AD.list().filter(x => x.id !== id); AD.save(l);
  if (AD.sel() === id) store.set("af_addr_sel", l[0] ? l[0].id : null);
  renderAddrHdr(); openAddr("list"); toast(t("adRemoved"));
}
function addrCard(a, on) {
  const ic = a.label === "work" ? "work" : a.label === "other" ? "pin" : "home";
  return `<div class="ad-item${on ? " on" : ""}"><button class="ad-main" type="button" data-ad-sel="${esc(a.id)}"><span class="ad-ic">${ICO(ic)}${on ? `<i>${t("adHere")}</i>` : ""}</span><span class="ad-bd"><b>${t("adL_" + (a.label || "home"))}</b><span class="ad-tx">${esc(addrText(a))}${a.landmark ? ", " + esc(a.landmark) : ""}</span>${a.phone ? `<small>${t("phone")}: <b>${esc(a.phone)}</b></small>` : ""}</span>${on ? `<span class="ad-ok"><svg class="i"><use href="#check"/></svg></span>` : ""}</button>
  <div class="ad-acts"><button type="button" data-ad-edit="${esc(a.id)}">${t("adEdit")}</button><button type="button" data-ad-del="${esc(a.id)}">${t("adDel")}</button><button type="button" data-ad-share="${esc(a.id)}">${t("adShare")}</button></div></div>`;
}
function openAddr(mode, id, keep) {
  if (!keep) S.adDraft = null;
  S.adMode = mode; S.adEdit = id || null;
  const b = $("#addrBody"), l = AD.list(), cur = curAddr();
  if (mode === "form") {
    const a = S.adDraft || l.find(x => x.id === id) || {}, lab = a.label || "home";
    b.innerHTML = `<div class="ad-hd"><button class="ac-back" type="button" data-ad-back aria-label="Back"><svg class="i"><use href="#back"/></svg></button><h3>${t(id ? "adEditT" : "adNewT")}</h3></div>
    <button class="ad-row ad-cur solo" type="button" data-ad-locate="form">${ICO("pin")}<span><b>${t("adUseLoc")}</b><small id="adLocMsg">${a.pin ? t("adLocSet") : t("adLocWhy")}</small></span><svg class="i ch"><use href="#chev"/></svg></button><div id="adArea"></div>
    <p class="ad-lbl">${t("adSaveAs")}</p>
    <div class="ad-labels" role="group">${["home", "work", "other"].map(k => `<button type="button" data-ad-label="${k}" aria-pressed="${lab === k}">${ICO(k === "other" ? "pin" : k)}${t("adL_" + k)}</button>`).join("")}</div>
    <form id="adForm" novalidate>
      <div class="f" id="fAdH"><label for="adH">${t("adHouse")}</label><input id="adH" value="${esc(a.house || "")}" autocomplete="address-line1"><span class="err"></span></div>
      <div class="f"><label for="adA">${t("adArea")}</label><input id="adA" value="${esc(a.area || "")}" autocomplete="address-line2"></div>
      <div class="f"><label for="adL">${t("landmark")}</label><input id="adL" value="${esc(a.landmark || "")}"></div>
      <div class="f"><label for="adN">${t("name")}</label><input id="adN" value="${esc(a.name || (S.profile && S.profile.full_name) || "")}" autocomplete="name"></div>
      <div class="f" id="fAdP"><label for="adP">${t("phone")}</label><input id="adP" inputmode="numeric" maxlength="10" value="${esc(a.phone || (S.profile && S.profile.phone) || "")}" placeholder="98XXXXXXXX"><span class="err"></span></div>
      <button class="btn btn-p btn-block" type="button" data-ad-save="${esc(id || "")}">${t("adSave")}</button></form>`;
  } else {
    b.innerHTML = `<h3 class="ad-t">${t("adTitle")}</h3>
    <label class="search ad-q"><svg class="i"><use href="#search"/></svg><input id="adQ" type="search" placeholder="${esc(t("adSearch"))}" autocomplete="off"></label>
    <div class="ad-card">
      <button class="ad-row ad-cur" type="button" data-ad-locate="list">${ICO("pin")}<span><b>${t("adUseLoc")}</b><small id="adLocMsg">${t("adLocSub")}</small></span><svg class="i ch"><use href="#chev"/></svg></button>
      <button class="ad-row ad-add" type="button" data-ad-new>${ICO("plus")}<span><b>${t("adAdd")}</b></span><svg class="i ch"><use href="#chev"/></svg></button>
    </div>
    ${l.length ? `<h4 class="ad-h">${t("adSaved")}</h4><div id="adList">${l.map(a => addrCard(a, cur && cur.id === a.id)).join("")}</div>` : `<p class="ad-none">${t("adNone")}</p>`}`;
    $("#adQ").addEventListener("input", e => { const q = e.target.value.trim().toLowerCase(); $$("#adList .ad-item").forEach(x => { x.hidden = !!q && !x.textContent.toLowerCase().includes(q); }); });
  }
  if (!$("#addrSheet").classList.contains("open")) openLayer($("#addrSheet"));
  if (mode === "form") { const a = S.adDraft || l.find(x => x.id === id) || {}; if (a.pin) adAreaCheck(a.pin, addrText(a)); }
}
async function adAreaCheck(pin, text) {
  if (!sb || !S.session) return;
  let data = null; try { ({ data } = await sb.rpc("delivery_quote", { p_sub: 0, p_lat: pin[0], p_lng: pin[1], p_address: text || null })); } catch {}
  const el = $("#adArea"); if (!el || !data) return;
  if (Array.isArray(data.stores)) S.stores = data.stores;
  el.innerHTML = !data.out_of_area ? `<p class="area ok">✓ ${L("We deliver here.", "यहाँ डिलीवरी होती है।")}</p>`
    : `<div class="area no"><b>😔 ${L("No delivery here yet", "अभी यहाँ डिलीवरी नहीं है")}</b><small>${L("We'll start delivery in your area very soon — our team will talk to you.", "हम आपके इलाके में बहुत जल्द डिलीवरी शुरू करेंगे — हमारी टीम आपसे बात करेगी।")}${(data.stores || []).length ? "<br>" + L("Meanwhile you can order with pickup from our store:", "तब तक हमारे स्टोर से पिकअप करके ऑर्डर कर सकते हैं:") + " " + data.stores.map(x => esc(x.name + " — " + (x.address || ""))).join("; ") : ""}</small></div>`;
}
function adCollect() {
  const lab = $("[data-ad-label][aria-pressed=true]");
  return { label: lab ? lab.dataset.adLabel : "home", house: $("#adH").value.trim(), area: $("#adA").value.trim(), landmark: $("#adL").value.trim(), name: $("#adN").value.trim(), phone: $("#adP").value.replace(/\D/g, "").slice(-10) };
}
function saveAddr(id) {
  const v = adCollect(), okP = !v.phone || /^[6-9]\d{9}$/.test(v.phone);
  setErr("fAdH", v.house || v.area ? "" : t("errAddr")); setErr("fAdP", okP ? "" : t("errPhone"));
  if (!(v.house || v.area) || !okP) return;
  const l = AD.list(), pin = (S.adDraft && S.adDraft.pin) || null; let a = id && l.find(x => x.id === id);
  if (a) Object.assign(a, v, { pin: pin || a.pin || null }); else { a = { id: "a" + Date.now(), ...v, pin }; l.unshift(a); }
  AD.save(l); S.adDraft = null; selectAddr(a.id);
}
function adLocate(inForm) {
  const msg = () => $("#adLocMsg");
  if (!navigator.geolocation) { if (msg()) msg().textContent = t("pinDenied"); return; }
  if (msg()) msg().textContent = t("pinGetting");
  navigator.geolocation.getCurrentPosition(async pos => {
    const pin = [+pos.coords.latitude.toFixed(6), +pos.coords.longitude.toFixed(6)]; let area = "";
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=en&lat=${pin[0]}&lon=${pin[1]}`);
      const ad = ((await r.json()) || {}).address || {};
      area = [ad.road, ad.neighbourhood || ad.suburb || ad.quarter || ad.residential, ad.city || ad.town || ad.village || ad.county, ad.postcode].filter(Boolean).join(", ");
    } catch {}
    S.pin = pin; store.set("af_pin", pin);
    const base = inForm && $("#adH") ? adCollect() : { label: "home" };
    S.adDraft = { ...base, area: area || base.area || "", pin };
    openAddr("form", inForm ? S.adEdit : null, true);
  }, () => { if (msg()) msg().textContent = t("pinDenied"); }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
}

/* ---------------- cookie consent, data export, account deletion ---------------- */
function showCookieBar(force) {
  const bar = $("#ckBar"); if (!bar) return;
  if (!force && store.get("af_consent", null)) { bar.hidden = true; return; }
  bar.innerHTML = `<p><b>${t("ckTitle")}</b> ${t("ckText")} <a href="privacy.html#cookies">${t("ckMore")}</a></p>
    <div class="ck-btns"><button class="btn btn-o" type="button" data-ck="0">${t("ckReject")}</button><button class="btn btn-p" type="button" data-ck="1">${t("ckAccept")}</button></div>`;
  bar.hidden = false;
}
function setConsent(yes) {
  const was = analyticsOK();
  store.set("af_consent", { a: yes ? 1 : 0, v: CONSENT_V, at: new Date().toISOString() });
  $("#ckBar").hidden = true;
  if (yes) { window.afLoadAnalytics && window.afLoadAnalytics(); track("visit"); toast(t("ckSaved")); return; }
  // remove analytics cookies and stop scripts already running
  document.cookie.split(";").map(c => c.split("=")[0].trim()).filter(n => /^(_ga|_gid|_gat|_clck|_clsk|CLID|MUID|ANONCHK|SM)/.test(n))
    .forEach(n => { for (const d of ["", location.hostname, "." + location.hostname]) document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? "; domain=" + d : ""}`; });
  try { localStorage.removeItem("af_vid"); } catch {}
  toast(t("ckSaved"));
  if (was) setTimeout(() => location.reload(), 600);
}
async function needConsent() {
  if (!S.session || !S.profile || S.profile.terms_version === CONSENT_V) return false;
  if (ss.get("af_agree") === CONSENT_V) { try { await sb.rpc("record_consent", { p_version: CONSENT_V }); S.profile.terms_version = CONSENT_V; ss.del("af_agree"); return false; } catch {} }
  return true;
}
async function exportData() {
  const btn = $("[data-export]"); if (btn) btn.disabled = true;
  try {
    const { data, error } = await sb.rpc("export_my_data"); if (error) throw error;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "annadata-my-data-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast(t("exDone"));
  } catch { toast(t("loadErr")); }
  if (btn) btn.disabled = false;
}
async function deleteAccount() {
  const v = ($("#delConfirm")?.value || "").trim().toUpperCase();
  if (v !== "DELETE") return setErr("fDel", t("delType"));
  setErr("fDel", ""); const btn = $("[data-del-go]"); btn.disabled = true;
  try {
    await fnCall("delete-account", { confirm: "DELETE" });
    try { await sb.auth.signOut({ scope: "local" }); } catch {}
    ["af_addrs", "af_addr_sel", "af_checkout", "af_pin", "af_login_email", "af_cart"].forEach(k => store.del(k));
    S.session = null; S.profile = null; S.accData = null; S.rw = null; S.cart = {};
    closeLayer($("#accDrawer")); renderScratchStrip(); $("#accDot").hidden = true; updateWalletChip(); renderAddrHdr();
    alert(t("delDone"));
    location.reload();
  } catch (e) {
    const c = e.code || e.message || "";
    setErr("fDel", c === "WALLET_NOT_EMPTY" ? t("delWallet") : c === "OPEN_ORDERS" ? t("delOpen") : c === "ADMIN_ACCOUNT" ? t("delAdmin") : t("loadErr"));
    btn.disabled = false;
  }
}

/* ---------------- events ---------------- */
/* ================= growth & trust: reorder, guarantee, rating, photo claims, referral, tokri, "Aaj kya banaye?" ================= */
const L = (en, hi) => S.lang === "hi" ? hi : en;
const GDAYS = [[1, "Mon", "सोम"], [2, "Tue", "मंगल"], [3, "Wed", "बुध"], [4, "Thu", "गुरु"], [5, "Fri", "शुक्र"], [6, "Sat", "शनि"], [7, "Sun", "रवि"]];
const BK_SLOTS = ["7 AM–12 PM", "7–8 AM", "8–9 AM", "9–10 AM", "10–11 AM", "11 AM–12 PM"];
function keyForItem(it) {
  const p = S.products.find(x => x.id === it.id); if (!p || p.oos) return null;
  const o = p.options.find(o => o.k === it.opt || o.en === it.opt); return o ? p.id + "|" + o.k : null;
}
function addItemsToCart(items, mult = 1) {
  let n = 0;
  for (const it of items || []) { const k = keyForItem(it); if (!k) continue; const q = Math.max(1, Math.round((it.qty || 1) * mult)); S.cart[k] = Math.min(50, (S.cart[k] || 0) + q); n++; }
  saveCart(); renderGrid(); renderCartUI(); renderOffers();
  return n;
}
const guarHTML = () => `<div class="guar"><img src="assets/ic/shield.png" alt="" width="38" height="38"><span><b>${L("Fresh or your money back", "ताज़ा नहीं तो पैसा वापस")}</b><small>${L("Anything not fresh? Send a photo, money comes back to your wallet.", "कुछ ख़राब निकले तो फ़ोटो भेजें, पैसा वॉलेट में वापस।")}</small></span></div>`;

/* ---- "Frequently bought" (Blinkit style): only for customers who have ordered before ---- */
async function loadLastOrder() {
  if (!S.session) { S.lastOrd = null; S.bought = []; return renderReorder(); }
  try {
    const { data } = await sb.from("orders").select("id,items,total,status,created_at").eq("user_id", S.session.user.id).neq("status", "cancelled").order("created_at", { ascending: false }).limit(40);
    const os = data || [];
    S.lastOrd = os[0] || null;
    const m = {};
    os.forEach((o, n) => (o.items || []).forEach(it => { const x = m[it.id] = m[it.id] || { id: it.id, count: 0, last: n }; x.count += it.qty || 1; x.last = Math.min(x.last, n); }));
    S.bought = Object.values(m).sort((a, b) => b.count - a.count || a.last - b.last);
  } catch { S.lastOrd = null; S.bought = []; }
  renderReorder();
}
function boughtProducts() { return (S.bought || []).map(b => S.products.find(p => p.id === b.id)).filter(p => p && p.options && p.options.length); }
function boughtGroups() {
  const g = {};
  for (const p of boughtProducts()) { const c = (window.CATS || []).find(x => x.id === p.category); const k = c ? c.id : "other"; (g[k] = g[k] || { cat: c, items: [] }).items.push(p); }
  return Object.entries(g).map(([k, v]) => ({ k, name: v.cat ? v.cat[S.lang] || v.cat.en : L("More", "और"), items: v.items })).sort((a, b) => b.items.length - a.items.length);
}
const fbCard = g => `<button class="fb-card" type="button" data-g-fb="${g.k}"><span class="fb-pics">${g.items.slice(0, 3).map(p => `<span><img src="${imgSrc(p)}" alt="" loading="lazy" width="120" height="120"></span>`).join("")}${g.items.length > 3 ? `<em>+${g.items.length - 3} ${L("more", "और")}</em>` : ""}</span><b>${esc(g.name)}</b></button>`;
function renderReorder() {
  const el = $("#reBox"); if (!el) return;
  const gs = S.session ? boughtGroups() : [];
  if (!gs.length) { el.hidden = true; el.innerHTML = ""; return; }
  const all = boughtProducts();
  el.hidden = false;
  el.innerHTML = `<div class="fb"><h2>${L("Your regular sabzi", "आपकी रोज़ की सब्ज़ी")}</h2>
    <div class="fb-grid">${gs.slice(0, 3).map(fbCard).join("")}</div>
    <button class="fb-all" type="button" data-g-fb="all"><span class="fb-mini">${all.slice(0, 3).map(p => `<img src="${imgSrc(p)}" alt="" width="40" height="40">`).join("")}</span>${L("See all you've bought", "पहले ख़रीदी सारी सब्ज़ी देखें")} <svg class="i"><use href="#arrow"/></svg></button></div>`;
}
function openBought(cat) {
  S.fbCat = cat || "all"; renderBought(); openLayer($("#fbPage")); $("#fbBody").scrollTop = 0; track("view_bought", S.fbCat);
}
function renderBought() {
  const gs = boughtGroups(), all = boughtProducts();
  const list = S.fbCat === "all" ? all : (gs.find(g => g.k === S.fbCat) || { items: [] }).items;
  $("#fbBody").innerHTML = `<div class="fb-head"><h3>${L("Frequently", "बार-बार")}<small>${L("BOUGHT", "ख़रीदी")}</small></h3><img src="assets/hero-pile.png?v=1" alt="" width="180" height="123"></div>
    <h4 class="fb-h">${L("Your most ordered", "आपकी सबसे ज़्यादा मँगाई")}</h4>
    <div class="fb-grid two">${gs.map(g => fbCard(g).replace('class="fb-card"', `class="fb-card${S.fbCat === g.k ? " on" : ""}"`)).join("")}</div>
    <h4 class="fb-h">${S.fbCat === "all" ? L("Previously bought", "पहले ख़रीदी") : esc((gs.find(g => g.k === S.fbCat) || {}).name || "")}${S.fbCat !== "all" ? ` <button class="linkbtn" type="button" data-g-fb="all">${L("Show all", "सब दिखाएँ")}</button>` : ""}</h4>
    <div class="pgrid fb-items">${list.map(cardHTML).join("")}</div>
    <button class="btn btn-o btn-block" type="button" data-close data-goto-shop style="margin:16px 0 8px">${L("See all products", "सारी सब्ज़ियाँ देखें")}</button>`;
}

/* ---- ratings & photo claims (inside "Your orders") ---- */
function orderExtras(o) {
  const st = o.status_times || {}, del = st.delivered ? new Date(st.delivered) : null;
  if (o.status !== "delivered") return "";
  const recent = del && Date.now() - del.getTime() < 3 * 864e5, claimOk = del && Date.now() - del.getTime() < 864e5;
  const rated = (S.accData?.ratings || {})[o.id];
  const cs = (S.accData?.complaints || []).filter(c => c.order_id === o.id);
  let h = "";
  if (rated) h += `<div class="rate done">${L("Your rating", "आपकी रेटिंग")}: <span>${["", "😞", "😐", "😊"][rated]}</span></div>`;
  else if (recent) h += `<div class="rate"><span>${L("How was the sabzi?", "सब्ज़ी कैसी थी?")}</span><button type="button" data-g-rate="${o.id}|3" aria-label="Good">😊</button><button type="button" data-g-rate="${o.id}|2" aria-label="Okay">😐</button><button type="button" data-g-rate="${o.id}|1" aria-label="Bad">😞</button></div>`;
  for (const c of cs) h += `<div class="claim-st ${c.status}">${c.status === "resolved" ? (c.refund ? L(`✓ ₹${c.refund} returned to your wallet`, `✓ ₹${c.refund} वॉलेट में वापस`) : L("✓ Complaint resolved", "✓ शिकायत सुलझ गई")) + (c.resolution ? ` · ${esc(c.resolution)}` : "") : L("⏳ Complaint received, we'll reply today", "⏳ शिकायत मिल गई, आज ही जवाब देंगे")}</div>`;
  if (claimOk && !cs.some(c => c.status === "open")) h += `<button class="btn btn-o btn-block claim-btn" type="button" data-g-claim="${o.id}">🛡️ ${L("Something not fresh? Get money back", "कुछ ख़राब निकला? पैसा वापस लें")}</button>`;
  return h;
}
function claimView() {
  const o = (S.accData?.orders || []).find(x => x.id === S.claimOrd);
  if (!o) return `<p class="msg">${L("Order not found.", "ऑर्डर नहीं मिला।")}</p>`;
  return `<div class="box claim">${guarHTML()}
    <h5>${L("Which item was not right?", "कौन सी चीज़ ठीक नहीं थी?")}</h5>
    <div class="cl-items">${(o.items || []).map((i, n) => `<label class="cl-it"><input type="checkbox" value="${n}" class="clItem"><span>${esc(i.name)} <small>${esc(i.opt || "")} × ${i.qty}</small></span></label>`).join("")}</div>
    <h5>${L("Add a photo (up to 3)", "फ़ोटो लगाएँ (3 तक)")}</h5>
    <label class="cl-photo"><input type="file" id="clPhotos" accept="image/*" multiple hidden><span>📷 ${L("Take or choose photo", "फ़ोटो खींचें या चुनें")}</span></label>
    <div class="cl-prev" id="clPrev"></div>
    <div class="f" id="fClaim"><label for="clMsg">${L("What was wrong? (optional)", "क्या दिक्कत थी? (वैकल्पिक)")}</label><textarea id="clMsg" rows="3" maxlength="1000" placeholder="${L("e.g. 3 tomatoes were soft", "जैसे 3 टमाटर गले हुए थे")}"></textarea><span class="err"></span></div>
    <button class="btn btn-p btn-block" type="button" data-g-claim-send>${L("Send complaint", "शिकायत भेजें")}</button>
    <p class="tp-sub" style="margin-top:8px">${L("We check every photo and reply the same day. Refunds go to your Annadata wallet.", "हम हर फ़ोटो देखते हैं और उसी दिन जवाब देते हैं। पैसा आपके अन्नदाता वॉलेट में आता है।")}</p></div>`;
}
async function shrinkImg(file) {
  try {
    const img = await createImageBitmap(file), s = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, "image/jpeg", 0.72));
  } catch { return file.size < 3e6 ? file : null; }
}
async function sendClaim() {
  const o = (S.accData?.orders || []).find(x => x.id === S.claimOrd); if (!o) return;
  const picked = $$(".clItem").filter(i => i.checked).map(i => o.items[+i.value]);
  const msg = ($("#clMsg")?.value || "").trim();
  if (!picked.length && msg.length < 3) return setErr("fClaim", L("Pick the item or write what was wrong", "चीज़ चुनें या लिखें क्या दिक्कत थी"));
  const btn = $("[data-g-claim-send]"); btn.disabled = true; btn.textContent = L("Sending…", "भेज रहे हैं…");
  const paths = [];
  try {
    for (const [i, f] of (S.claimFiles || []).slice(0, 3).entries()) {
      const blob = await shrinkImg(f); if (!blob) continue;
      const path = `${S.session.user.id}/${o.id}-${Date.now()}-${i}.jpg`;
      const { error } = await sb.storage.from("complaint-photos").upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error; paths.push(path);
    }
    const { error } = await sb.rpc("submit_complaint2", { p_order: o.id, p_message: msg, p_items: picked, p_photos: paths });
    if (error) throw error;
    S.claimFiles = []; toast(L("Complaint received. We'll reply today.", "शिकायत मिल गई। आज ही जवाब देंगे।"));
    S.accTab = "orders"; S.accData = null; loadAccount(true);
  } catch (e) { setErr("fClaim", errText(e)); btn.disabled = false; btn.textContent = L("Send complaint", "शिकायत भेजें"); }
}
async function rateOrder(id, stars) {
  const { error } = await sb.rpc("rate_order", { p_order: id, p_stars: stars, p_note: null });
  if (error) return toast(errText(error));
  S.accData.ratings = { ...(S.accData.ratings || {}), [id]: stars };
  if (stars === 1) { S.claimOrd = id; S.claimFiles = []; S.accTab = "claim"; toast(L("Sorry! Tell us what was wrong.", "माफ़ कीजिए! बताइए क्या दिक्कत थी।")); }
  else toast(L("Thank you!", "धन्यवाद!"));
  renderAccount();
}

/* ---- referral ---- */
(function captureRef() {
  const u = new URL(location.href), r = (u.searchParams.get("ref") || "").toUpperCase();
  if (/^[A-Z0-9]{6}$/.test(r)) { store.set("af_ref", r); u.searchParams.delete("ref"); history.replaceState(null, "", u.pathname + u.search + u.hash); }
})();
async function tryApplyRef() {
  const code = store.get("af_ref", null); if (!code || !S.session) return;
  const { error } = await sb.rpc("apply_referral", { p_code: code });
  if (!error) { store.del("af_ref"); toast(L("🎁 ₹50 gift added! Use it on your first order of ₹199+", "🎁 ₹50 का तोहफ़ा मिला! ₹199+ के पहले ऑर्डर पर लगेगा")); refreshRewardsQuiet && refreshRewardsQuiet(); return; }
  if (/BAD_CODE|OWN_CODE|ALREADY|NOT_NEW|REF_LIMIT/.test(error.message || "")) store.del("af_ref");
}
async function loadRef() {
  const { data, error } = await sb.rpc("my_referral");
  S.ref = error ? { err: errText(error) } : data; if (S.accTab === "refer") renderAccount();
}
const refLink = () => S.ref?.code ? `${location.origin}${location.pathname}?ref=${S.ref.code}` : "";
function referView() {
  const r = S.ref; if (!r) { loadRef(); return `<p class="msg">${t("loadingAcc")}</p>`; }
  if (r.err) return `<p class="msg err">${esc(r.err)}</p>`;
  return `<div class="ref-hero"><img src="assets/ic/gift.png" alt="" width="84" height="84"><h4>${L("Invite friends, both of you save", "दोस्त को बुलाओ, दोनों का फ़ायदा")}</h4>
    <p>${L("Your friend gets ₹50. You get 5% of every order they get delivered, for 3 months.", "दोस्त को ₹50 मिलेंगे। आपको दोस्त के हर डिलीवर ऑर्डर का 5%, 3 महीने तक।")}</p>
    <div class="ref-code"><small>${L("Your code", "आपका कोड")}</small><b>${esc(r.code || "")}</b><button class="btn btn-w" type="button" data-g-copy>${L("Copy link", "लिंक कॉपी")}</button></div>
    <button class="btn btn-g btn-block" type="button" data-g-share-ref>📤 ${L("Share with friends", "दोस्तों को भेजें")}</button></div>
    <div class="ref-stats"><div><b>${r.friends}</b><small>${L("Friends joined", "दोस्त जुड़े")}</small></div><div><b>${r.ordered}</b><small>${L("Ordered", "ऑर्डर किया")}</small></div><div><b>${fmt(r.earned)}</b><small>${L("You earned", "आपकी कमाई")}</small></div></div>
    <div class="box"><h5>${L("How it works", "कैसे काम करता है")}</h5><ol class="ref-steps">
      <li>${L("Send your link to a friend.", "अपना लिंक दोस्त को भेजें।")}</li>
      <li>${L("Friend logs in with your link: ₹50 in their wallet (on first order of ₹199+, within 30 days).", "दोस्त आपके लिंक से लॉगिन करे: उसे ₹50 (₹199+ के पहले ऑर्डर पर, 30 दिन में)।")}</li>
      <li>${L("Every order of theirs that gets delivered: 5% of the sabzi amount in your wallet, for 3 months.", "दोस्त का हर डिलीवर ऑर्डर: सब्ज़ी की रकम का 5% आपके वॉलेट में, 3 महीने तक।")}</li></ol>
      <p class="tp-sub">${L("Wallet money is only for shopping on Annadata, it cannot be withdrawn. If an order is cancelled, its 5% is taken back. One gift per new customer.", "वॉलेट का पैसा सिर्फ़ अन्नदाता पर ख़रीदारी के लिए है, निकाला नहीं जा सकता। ऑर्डर कैंसल हुआ तो उसका 5% वापस। हर नए ग्राहक को एक ही बार।")}</p></div>
    ${r.can_apply ? `<div class="box"><h5>${L("Have a friend's code?", "दोस्त का कोड है?")}</h5><div class="f" id="fRef"><input id="refIn" maxlength="6" autocapitalize="characters" placeholder="ABC123"><span class="err"></span></div><button class="btn btn-p btn-block" type="button" data-g-ref-apply>${L("Apply code", "कोड लगाएँ")}</button></div>` : ""}`;
}
async function applyRefManual() {
  const v = ($("#refIn")?.value || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(v)) return setErr("fRef", L("Enter the 6-letter code", "6 अक्षर का कोड डालें"));
  const { error } = await sb.rpc("apply_referral", { p_code: v });
  if (error) return setErr("fRef", /BAD_CODE/.test(error.message) ? L("Code not found", "कोड नहीं मिला") : /OWN_CODE/.test(error.message) ? L("You can't use your own code", "अपना कोड नहीं लगा सकते") : /NOT_NEW/.test(error.message) ? L("Codes work only for new customers", "कोड सिर्फ़ नए ग्राहकों के लिए है") : errText(error));
  toast(L("🎁 ₹50 gift added!", "🎁 ₹50 का तोहफ़ा मिला!")); S.ref = null; refreshRewardsQuiet && refreshRewardsQuiet(); renderAccount();
}
function shareRef() {
  const msg = L(`I get fresh morning sabzi from Annadata Fresh Mart, Sikar. Join with my link and get ₹50 on your first order: `, `मैं अन्नदाता फ्रेश मार्ट, सीकर से सुबह की ताज़ी सब्ज़ी मँगाता हूँ। मेरे लिंक से जुड़ो, पहले ऑर्डर पर ₹50 मिलेंगे: `);
  if (navigator.share) navigator.share({ title: "Annadata Fresh Mart", text: msg, url: refLink() }).catch(() => {});
  else navigator.clipboard?.writeText(msg + refLink()).then(() => toast(L("Copied", "कॉपी हो गया")));
}

/* ---- Tokri (weekly repeat basket) ---- */
const bkErr = e => /LOW_BALANCE/.test(e) ? L("wallet balance was low", "वॉलेट में पैसा कम था") : /ITEM_UNAVAILABLE|NO_ITEMS/.test(e) ? L("items were not available", "सब्ज़ी उपलब्ध नहीं थी") : /OUT_OF_AREA/.test(e) ? L("address is outside our area", "पता हमारे इलाके से बाहर है") : e;
function nextBasketDate(b) {
  const now = new Date(), start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() + (now.getHours() < 21 ? 1 : 2));
  for (let i = 0; i < 9; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const iso = d.getDay() || 7, ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if ((b.days || []).includes(iso) && b.skip_date !== ymd) return d;
  }
  return null;
}
const itemName = it => { const p = S.products.find(x => x.id === it.id); const o = p && p.options.find(o => o.k === it.opt); return p ? `${p["name_" + S.lang] || p.name_en}${o ? " " + o.en : ""} × ${it.qty}` : it.id; };
const draftPrice = items => (items || []).reduce((a, it) => { const p = S.products.find(x => x.id === it.id), o = p && p.options.find(o => o.k === it.opt); return a + (o ? o.price * it.qty : 0); }, 0);
function cartAsItems() { return Object.entries(S.cart).map(([k, q]) => { const [id, opt] = k.split("|"); return { id, opt, qty: q }; }); }
function tokriView() {
  const bs = S.accData?.baskets || [];
  const dayChips = sel => GDAYS.map(([n, en, hi]) => `<button type="button" class="dchip" data-g-day="${n}" aria-pressed="${sel.includes(n)}">${L(en, hi)}</button>`).join("");
  let h = `<div class="tk-hero"><img src="assets/ic/cart.png" alt="" width="64" height="64"><div><b>${L("Your weekly tokri", "आपकी हफ़्ते की टोकरी")}</b><small>${L("Set it once. We place the order on your chosen days, you can change it till 9 PM the night before.", "एक बार सेट करें। चुने हुए दिन ऑर्डर अपने आप बनेगा, एक रात पहले 9 बजे तक बदल सकते हैं।")}</small></div></div>`;
  for (const b of bs) {
    const nd = nextBasketDate(b), ndl = nd ? nd.toLocaleDateString(S.lang === "hi" ? "hi-IN" : "en-IN", { weekday: "short", day: "numeric", month: "short" }) : "—";
    h += `<div class="box tk-card${b.active ? "" : " off"}"><div class="row"><b>🧺 ${esc(b.title || "Meri tokri")}</b><span class="num">${fmt(draftPrice(b.items))}</span></div>
      <p class="tk-items">${esc(b.items.map(itemName).join(", "))}</p>
      <p class="tk-meta">${b.days.map(d => L(GDAYS[d - 1][1], GDAYS[d - 1][2])).join(", ")} · ${esc(b.slot)} · ${b.pay === "wallet" ? L("Wallet", "वॉलेट") : L("Cash/UPI on delivery", "डिलीवरी पर कैश/UPI")}</p>
      <p class="tk-next">${b.active ? `${L("Next delivery", "अगली डिलीवरी")}: <b>${ndl}</b>${b.skip_date ? ` · <small>${L("one day skipped", "एक दिन छोड़ा")}</small>` : ""}` : L("Paused", "रुकी हुई")}${b.last_error ? `<br><small class="err">${L("Last time the order could not be placed", "पिछली बार ऑर्डर नहीं बन पाया")}: ${esc(bkErr(b.last_error))}</small>` : ""}</p>
      <div class="tk-acts">${b.active ? `<button class="btn btn-w" type="button" data-g-bk="${b.id}|${b.skip_date ? "unskip" : "skip"}">${b.skip_date ? L("Undo skip", "छोड़ना रद्द") : L("Skip next", "अगली छोड़ें")}</button><button class="btn btn-w" type="button" data-g-bk="${b.id}|pause">${L("Pause", "रोकें")}</button>` : `<button class="btn btn-w" type="button" data-g-bk="${b.id}|resume">${L("Resume", "फिर शुरू")}</button>`}<button class="btn btn-w" type="button" data-g-bk="${b.id}|delete">${L("Delete", "हटाएँ")}</button></div></div>`;
  }
  const d = S.tokriDraft;
  if (d) {
    h += `<div class="box tk-new"><h5>${L("New tokri", "नई टोकरी")}</h5>
      <p class="tk-items">${esc(d.items.map(itemName).join(", "))}</p><p class="tk-meta">${L("About", "लगभग")} <b>${fmt(draftPrice(d.items))}</b> ${L("per delivery (today's rates)", "हर डिलीवरी (आज के रेट)")}</p>
      <div class="f"><label for="tkTitle">${L("Name", "नाम")}</label><input id="tkTitle" maxlength="40" value="${esc(d.title || L("Weekly sabzi", "हफ़्ते की सब्ज़ी"))}"></div>
      <label class="lbl">${L("Delivery days", "डिलीवरी के दिन")}</label><div class="dchips">${dayChips(d.days)}</div>
      <div class="f"><label for="tkSlot">${L("Time", "समय")}</label><select id="tkSlot">${BK_SLOTS.map(s => `<option ${s === d.slot ? "selected" : ""}>${s}</option>`).join("")}</select></div>
      <div class="f"><label for="tkPay">${L("Payment", "भुगतान")}</label><select id="tkPay"><option value="cod">${L("Cash/UPI on delivery (wallet used first)", "डिलीवरी पर कैश/UPI (पहले वॉलेट से)")}</option><option value="wallet" ${d.pay === "wallet" ? "selected" : ""}>${L("Wallet only", "सिर्फ़ वॉलेट")}</option></select></div>
      <p class="tp-sub">${L("Delivered to your saved profile address. Prices are the rates on the day the order is placed.", "आपकी प्रोफ़ाइल के पते पर डिलीवरी। रेट वही लगेगा जो ऑर्डर बनने वाले दिन होगा।")}</p>
      <p class="msg err" id="tkErr" hidden></p>
      <button class="btn btn-p btn-block" type="button" data-g-bk-save>${L("Start my tokri", "मेरी टोकरी शुरू करें")}</button></div>`;
  } else if (bs.length < 3) {
    h += `<div class="tk-start"><button class="btn btn-p btn-block" type="button" data-g-bk-new="cart">${L("Make a tokri from my cart", "मेरे कार्ट से टोकरी बनाओ")}</button>${S.lastOrd ? `<button class="btn btn-o btn-block" type="button" data-g-bk-new="last">${L("Make a tokri from my last order", "पिछले ऑर्डर से टोकरी बनाओ")}</button>` : ""}</div>`;
  }
  return h;
}
function newDraft(src) {
  const items = src === "last" ? (S.lastOrd?.items || []).map(it => { const k = keyForItem(it); return k ? { id: k.split("|")[0], opt: k.split("|")[1], qty: it.qty } : null; }).filter(Boolean) : cartAsItems();
  if (!items.length) { toast(L("Add some sabzi to the cart first", "पहले कार्ट में सब्ज़ी डालें")); return false; }
  S.tokriDraft = { items, days: [1, 4], slot: BK_SLOTS[0], pay: "cod" }; return true;
}
async function saveTokri() {
  const d = S.tokriDraft; if (!d) return;
  const days = $$("[data-g-day]").filter(b => b.getAttribute("aria-pressed") === "true").map(b => +b.dataset.gDay);
  const err = m => { const e = $("#tkErr"); e.hidden = false; e.textContent = m; };
  if (!days.length) return err(L("Pick at least one day", "कम से कम एक दिन चुनें"));
  const { error } = await sb.rpc("save_basket", { p_id: null, p_title: $("#tkTitle").value, p_items: d.items, p_days: days, p_slot: $("#tkSlot").value, p_pay: $("#tkPay").value, p_active: true });
  if (error) return err(/NEED_ADDRESS/.test(error.message) ? L("Please fill your name, phone and address in Profile first.", "पहले प्रोफ़ाइल में नाम, फ़ोन और पता भरें।") : /MAX_BASKETS/.test(error.message) ? L("You can have up to 3 tokris.", "ज़्यादा से ज़्यादा 3 टोकरी।") : errText(error));
  S.tokriDraft = null; toast(L("Tokri started 🧺", "टोकरी शुरू हो गई 🧺")); loadAccount(true);
}
async function basketAction(id, act) {
  if (act === "delete" && !confirm(L("Delete this tokri?", "ये टोकरी हटा दें?"))) return;
  const { error } = await sb.rpc("basket_action", { p_id: id, p_action: act });
  if (error) return toast(errText(error));
  loadAccount(true);
}

/* ---- "Aaj kya banaye?" recipes ---- */
S.prefs = Object.assign({ family: 4, diet: "any", spice: "normal" }, store.get("af_prefs", {}) || {});
async function loadRecipes() {
  try { const { data } = await sb.from("recipes").select("id,title_en,title_hi,desc_en,desc_hi,time_min,tags,items,pantry_en,pantry_hi,steps_en,steps_hi,img,sort").eq("active", true).order("sort"); S.recipes = data || []; }
  catch { S.recipes = []; }
  renderCook();
}
const TAGL = { healthy: ["Light & healthy", "हल्का-फुल्का"], quick: ["Quick", "झटपट"], no_onion_garlic: ["No onion-garlic", "बिना प्याज़-लहसुन"], jain: ["Jain", "जैन"], kids: ["Kids like it", "बच्चों की पसंद"] };
const DIETL = { any: ["Everything", "सब चलेगा"], no_onion_garlic: ["No onion-garlic", "बिना प्याज़-लहसुन"], jain: ["Jain", "जैन"] };
function recipeFit(r) { const d = S.prefs.diet; return d === "any" || (d === "jain" ? r.tags.includes("jain") : r.tags.includes("no_onion_garlic") || r.tags.includes("jain")); }
function recipeLines(r, fam) {
  const m = (fam || S.prefs.family) / 4;
  return (r.items || []).map(it => { const p = S.products.find(x => x.id === it.id), o = p && !p.oos && p.options.find(o => o.k === it.opt); if (!o) return null; const q = Math.max(1, Math.round(it.qty * m)); return { p, o, q, key: p.id + "|" + o.k, price: o.price * q }; }).filter(Boolean);
}
function renderCook() {
  const el = $("#cookSec"); if (!el) return;
  const all = (S.recipes || []).filter(recipeFit);
  if (!all.length || !S.products.length) { el.hidden = true; return; }
  const day = Math.floor(Date.now() / 864e5), k = day % all.length, list = all.slice(k).concat(all.slice(0, k));
  const P = S.prefs;
  el.hidden = false;
  el.innerHTML = `<div class="ck-hd"><div><h2>${L("What to cook today?", "आज क्या बनाएँ?")} <span>🍲</span></h2><p class="sub">${L("Recipe + all the sabzi in one tap", "रेसिपी + सारी सब्ज़ी एक टैप में")}</p></div>
    <button class="ck-pref" type="button" data-g-prefs>👨‍👩‍👧 ${L(`${P.family} people`, `${P.family} लोग`)} · ${L(...DIETL[P.diet])} ✎</button></div>
    ${S.prefsOpen ? `<div class="ck-prefs"><div><span>${L("People at home", "घर में कितने लोग")}</span><div class="stp"><button type="button" data-g-fam="-1">−</button><b>${P.family}</b><button type="button" data-g-fam="1">+</button></div></div>
      <div><span>${L("Food", "खाना")}</span><div class="dchips">${Object.entries(DIETL).map(([k, v]) => `<button type="button" class="dchip" data-g-diet="${k}" aria-pressed="${P.diet === k}">${L(...v)}</button>`).join("")}</div></div>
      <button class="btn btn-p" type="button" data-g-prefs-save>${L("Save", "सेव करें")}</button></div>` : ""}
    <div class="ck-row">${list.map((r, i) => { const pr = S.products.find(x => x.id === r.img), tot = recipeLines(r).reduce((a, x) => a + x.price, 0);
      return `<button class="ck-card" type="button" data-g-recipe="${r.id}">${i < 1 ? `<em class="ck-badge">${L("Today's pick", "आज की पसंद")}</em>` : ""}<span class="ck-im">${pr ? `<img src="${imgSrc(pr)}" alt="" loading="lazy" width="200" height="200">` : ""}</span>
        <b>${esc(S.lang === "hi" ? r.title_hi || r.title_en : r.title_en)}</b><small>⏱ ${r.time_min} ${L("min", "मिनट")} · ${L("sabzi", "सब्ज़ी")} ${fmt(tot)}</small>
        <span class="ck-tags">${r.tags.slice(0, 2).map(x => `<i>${L(...(TAGL[x] || [x, x]))}</i>`).join("")}</span></button>`; }).join("")}</div>`;
}
function openRecipeSheet(id) {
  S.ck = { id, fam: S.prefs.family, skip: new Set() }; renderRecipeSheet(); openLayer($("#cookSheet")); track("view_cook", String(id));
}
function renderRecipeSheet() {
  const r = (S.recipes || []).find(x => x.id === S.ck.id); if (!r) return;
  const hi = S.lang === "hi", lines = recipeLines(r, S.ck.fam), tot = lines.filter(x => !S.ck.skip.has(x.key)).reduce((a, x) => a + x.price, 0);
  const steps = (hi && r.steps_hi?.length ? r.steps_hi : r.steps_en) || [];
  $("#ckBody").innerHTML = `<h4 id="ckTitle">${esc(hi ? r.title_hi || r.title_en : r.title_en)}</h4><p class="sub">${esc(hi ? r.desc_hi || r.desc_en || "" : r.desc_en || "")}</p>
    <div class="ck-meta"><span>⏱ ${r.time_min} ${L("min", "मिनट")}</span><span class="stp"><button type="button" data-g-ckfam="-1">−</button><b>${S.ck.fam} ${L("people", "लोग")}</b><button type="button" data-g-ckfam="1">+</button></span></div>
    <h5>${L("Sabzi from Annadata", "अन्नदाता से सब्ज़ी")}</h5>
    <div class="ck-lines">${lines.map(x => `<label class="ck-line"><input type="checkbox" data-g-ckitem="${x.key}" ${S.ck.skip.has(x.key) ? "" : "checked"}><span>${esc(x.p["name_" + S.lang] || x.p.name_en)} <small>${esc(x.o.en)} × ${x.q}</small></span><b class="num">${fmt(x.price)}</b></label>`).join("")}</div>
    <p class="ck-pantry">🏠 ${L("From your kitchen", "घर से")}: ${esc(hi ? r.pantry_hi || r.pantry_en || "" : r.pantry_en || "")}</p>
    <h5>${L("How to make", "कैसे बनाएँ")}</h5><ol class="ck-steps">${steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>
    <button class="btn btn-p btn-block ck-add" type="button" data-g-ck-add ${tot ? "" : "disabled"}>${L("Add all sabzi to cart", "सारी सब्ज़ी कार्ट में डालें")} · ${fmt(tot)}</button>
    <p class="tp-sub" style="text-align:center;margin-top:6px">${L("Home-style recipe. Not medical or diet advice.", "घरेलू रेसिपी। ये कोई मेडिकल या डाइट सलाह नहीं है।")}</p>`;
}
function addRecipeToCart() {
  const r = (S.recipes || []).find(x => x.id === S.ck.id); if (!r) return;
  const lines = recipeLines(r, S.ck.fam).filter(x => !S.ck.skip.has(x.key));
  for (const x of lines) S.cart[x.key] = Math.min(50, (S.cart[x.key] || 0) + x.q);
  saveCart(); renderGrid(); renderCartUI(); renderOffers(); track("add_recipe", String(r.id));
  closeLayer($("#cookSheet")); toast(L(`${lines.length} items added`, `${lines.length} चीज़ें कार्ट में`)); setTimeout(() => openCart("cart"), 250);
}
async function savePrefs() {
  store.set("af_prefs", S.prefs); S.prefsOpen = false; renderCook();
  if (S.session) { const { error } = await sb.rpc("save_prefs", { p: S.prefs }); if (error) console.warn(error); }
}

/* ---- account home extras ---- */
const growHomeHTML = () => `<button class="ref-card" type="button" data-g-tab="refer"><img src="assets/ic/gift.png" alt="" width="48" height="48"><span><b>${L("Invite a friend", "दोस्त को बुलाओ")}</b><small>${L("₹50 for them, 5% of their orders for you", "उन्हें ₹50, आपको उनके ऑर्डर का 5%")}</small></span><svg class="i ch"><use href="#chev"/></svg></button>`;

document.addEventListener("click", e => {
  const el = e.target.closest("button"); if (!el) return;
  const d = el.dataset;
  if (d.gFb) { if (layers.includes($("#fbPage"))) { S.fbCat = d.gFb; renderBought(); $("#fbBody").scrollTop = 0; return; } return openBought(d.gFb); }
  if ("gReorder" in d) { const n = addItemsToCart(S.lastOrd?.items); toast(L(`${n} items added`, `${n} चीज़ें कार्ट में`)); track("reorder", String(S.lastOrd?.id)); return openCart("cart"); }
  if (d.gReorderO) { const o = (S.accData?.orders || []).find(x => x.id === +d.gReorderO); const n = addItemsToCart(o?.items); toast(L(`${n} items added`, `${n} चीज़ें कार्ट में`)); closeLayer($("#accDrawer")); return setTimeout(() => openCart("cart"), 250); }
  if (d.gRate) { const [id, s] = d.gRate.split("|"); return rateOrder(+id, +s); }
  if (d.gClaim) { S.claimOrd = +d.gClaim; S.claimFiles = []; S.accTab = "claim"; return renderAccount(); }
  if ("gClaimSend" in d) return sendClaim();
  if (d.gTab) { S.accTab = d.gTab; if (d.gTab === "refer") S.ref = null; return renderAccount(); }
  if ("gCopy" in d) return navigator.clipboard?.writeText(refLink()).then(() => toast(L("Link copied", "लिंक कॉपी हो गया")));
  if ("gShareRef" in d) return shareRef();
  if ("gRefApply" in d) return applyRefManual();
  if (d.gBk) { const [id, a] = d.gBk.split("|"); return basketAction(+id, a); }
  if (d.gBkNew) { if (newDraft(d.gBkNew)) renderAccount(); return; }
  if ("gBkSave" in d) return saveTokri();
  if (d.gDay) { el.setAttribute("aria-pressed", String(el.getAttribute("aria-pressed") !== "true")); return; }
  if ("gTokriDone" in d) { if (!S.session) return openLogin(); S.lastOrd = S.lastOrder; if (!newDraft("last")) return; closeLayer($("#cartDrawer")); return setTimeout(() => openAccount("tokri"), 250); }
  if ("gTokriCart" in d) { if (!S.session) { return openLogin(); } newDraft("cart"); closeLayer($("#cartDrawer")); return setTimeout(() => openAccount("tokri"), 250); }
  if ("gPrefs" in d) { S.prefsOpen = !S.prefsOpen; return renderCook(); }
  if (d.gFam) { S.prefs.family = Math.max(1, Math.min(15, S.prefs.family + +d.gFam)); return renderCook(); }
  if (d.gDiet) { S.prefs.diet = d.gDiet; return renderCook(); }
  if ("gPrefsSave" in d) return savePrefs();
  if (d.gRecipe) return openRecipeSheet(+d.gRecipe);
  if (d.gCkfam) { S.ck.fam = Math.max(1, Math.min(15, S.ck.fam + +d.gCkfam)); return renderRecipeSheet(); }
  if ("gCkAdd" in d) return addRecipeToCart();
});
document.addEventListener("change", e => {
  const x = e.target;
  if (x.dataset && x.dataset.gCkitem) { x.checked ? S.ck.skip.delete(x.dataset.gCkitem) : S.ck.skip.add(x.dataset.gCkitem); return renderRecipeSheet(); }
  if (x.id === "clPhotos") {
    S.claimFiles = [...(S.claimFiles || []), ...x.files].slice(0, 3);
    $("#clPrev").innerHTML = S.claimFiles.map(f => `<img src="${URL.createObjectURL(f)}" alt="" width="72" height="72">`).join("");
  }
});

document.addEventListener("click", e => {
  const el = e.target.closest("button,a,[data-cat]"); if (!el) { if (e.target.id === "ov") closeLayer(); return; }
  const d = el.dataset;
  if (d.notify) return askNotify(d.notify);
  if ("areaReq" in d) return requestArea();
  if ("goPickup" in d) return setMode("pickup");
  if (d.add) { const p = S.products.find(x => x.id === d.add); if (!p || p.oos) return; if (p.options.length > 1) openSheet(p.id); else setQty(p.id + "|" + p.options[0].k, 1); return; }
  if (d.pdp) { e.preventDefault(); return openPdp(d.pdp); }
  if (d.recipe) { e.preventDefault(); return openRecipe(d.recipe); }
  if (d.pdopt) { const [pid, k] = d.pdopt.split("|"); S.pdpOpt[pid] = k; return renderPdp(); }
  if ("closePdp" in d) { e.preventDefault(); if (S.pdpRecipe) { history.back(); return; } closePdp(); if ("gotoShop" in d) setTimeout(() => $("#shop").scrollIntoView({ behavior: "smooth" }), 350); return; }
  if (d.addkey) return setQty(d.addkey, 1);
  if (d.inc) return setQty(d.inc, (S.cart[d.inc] || 0) + 1);
  if (d.dec) return setQty(d.dec, (S.cart[d.dec] || 0) - 1);
  if (d.sheet) return openSheet(d.sheet);
  if (d.cat) { S.cat = d.cat; S.q = ""; $$(".q-in").forEach(i => i.value = ""); renderCats(); renderGrid(); if (matchMedia("(max-width:900px)").matches || el.classList.contains("chip2")) $("#shop").scrollIntoView({ behavior: "smooth" }); return; }
  if (d.lang) { S.lang = d.lang; store.set("af_lang", S.lang); return applyLang(); }
  if ("openCart" in d) { e.preventDefault(); return openCart("cart"); }
  if ("close" in d) { closeLayer(el.closest(".drawer,.sheet,.modal") || undefined); if ("gotoShop" in d) $("#shop").scrollIntoView({ behavior: "smooth" }); if (S.view === "done") S.view = "cart"; return; }
  if ("openStory" in d) { e.preventDefault(); return openStory(); }
  if ("closeStory" in d) { closeStory(); if ("gotoShop" in d) setTimeout(() => $("#shop").scrollIntoView({ behavior: "smooth" }), 350); return; }
  if ("openMember" in d) { e.preventDefault(); return openAccount("wallet", true); }
  if ("openOrders" in d) { e.preventDefault(); if (layers.includes($("#cartDrawer"))) closeLayer($("#cartDrawer")); S.view = "cart"; return openAccount("orders"); }
  if (d.rep) { S.reportFor = +d.rep; renderAccount(); setTimeout(() => $("#repText")?.focus(), 50); return; }
  if (d.repSend) return sendReport(+d.repSend);
  if (d.track) return openTrack(+d.track);
  if (d.paynow) { const os = S.accData?.orders || []; const o = os.find(x => x.id === +d.paynow); return startOnlinePay({ id: +d.paynow, total: +d.amt, name: S.profile?.full_name, phone: S.profile?.phone, paid: false, ...(o ? { items: o.items } : {}) }); }
  if (d.tocod) return switchToCod(+d.tocod);
  if (d.combo) return addCombo(+d.combo);
  if ("scrOpen" in d) { if (layers.includes($("#accDrawer"))) closeLayer($("#accDrawer")); return openScratch(); }
  if ("scrShare" in d) return shareWin(false);
  if ("scrDl" in d) return shareWin(true);
  if ("scrInfo" in d) return openOfferInfo();
  if ("scrStart" in d) { if (layers.includes($("#offerSheet"))) closeLayer($("#offerSheet")); if (!S.session) return openLogin(); return $("#shop").scrollIntoView({ behavior: "smooth" }); }
  if ("gotoShop2" in d) return $("#shop").scrollIntoView({ behavior: "smooth" });
  if ("openAddr" in d) { e.preventDefault(); if (layers.includes($("#accDrawer"))) closeLayer($("#accDrawer")); if (!S.session) { S.afterLogin = "addr"; toast(L("Please log in first to add your address.", "पता जोड़ने के लिए पहले लॉगिन करें।")); return openLogin(); } return openAddr("list"); }
  if (d.adSel) { selectAddr(d.adSel); return; }
  if (d.adEdit) return openAddr("form", d.adEdit);
  if (d.adDel) { delAddr(d.adDel); return; }
  if (d.adLabel) { $$("[data-ad-label]").forEach(b => b.setAttribute("aria-pressed", String(b === el))); return; }
  if ("adNew" in d) return openAddr("form");
  if ("adLocate" in d) return adLocate(d.adLocate === "form");
  if ("adSave" in d) return saveAddr(d.adSave);
  if ("adBack" in d) return openAddr("list");
  if (d.tpAmt) { const inp = $("#tpAmt"); inp.value = (topAmt() + Number(d.tpAmt)); S.topAmt = inp.value; setErr("fTop", ""); return; }
  if (d.adShare) { const a = AD.list().find(x => x.id === d.adShare); if (!a) return; const txt = addrText(a) + (a.landmark ? ", " + a.landmark : ""); if (navigator.share) navigator.share({ text: txt }).catch(() => {}); else navigator.clipboard.writeText(txt).then(() => toast(t("copied")), () => {}); return; }
  if ("helpSend" in d) return sendHelp();
  if (d.ck !== undefined) return setConsent(d.ck === "1");
  if ("cookieSettings" in d) { e.preventDefault(); return showCookieBar(true); }
  if ("export" in d) return exportData();
  if ("delGo" in d) return deleteAccount();
  if ("consentOk" in d) { if (!$("#cAgree").checked) return setErr("fAgree", t("agreeErr")); return (async () => { try { await sb.rpc("record_consent", { p_version: CONSENT_V }); S.profile.terms_version = CONSENT_V; closeLayer($("#loginModal")); if (S.afterConsent === "checkout") { S.afterConsent = null; openCart("checkout"); } } catch { setErr("fAgree", t("loadErr")); } })(); }
  if ("shareApp" in d) { e.preventDefault(); const u = location.origin + location.pathname, m = t("shareMsg"); if (navigator.share) navigator.share({ title: "Annadata Fresh Mart", text: m, url: u }).catch(() => {}); else navigator.clipboard.writeText(m + " " + u).then(() => toast(t("copied")), () => {}); return; }
  if ("memStart" in d) { S.memPlan = "saathi"; return renderAccount(); }
  if ("login" in d) { closeLayer($("#accDrawer")); return openLogin(); }
  if (d.tab) { S.accTab = d.tab; S.memPlan = null; return renderAccount(); }
  switch (el.id) {
    case "accBtn": return openAccount("home");
    case "walletBtn": return openAccount("wallet");
    case "cartBack": S.view = "cart"; return renderDrawer();
    case "toCheckout": if (!S.session) { S.afterLogin = "checkout"; return openLogin(); } return needConsent().then(nc => { if (nc) { S.afterConsent = "checkout"; S.loginStep = "consent"; renderLogin(); return openLayer($("#loginModal")); } S.view = "checkout"; track("checkout"); renderDrawer(); });
    case "placeBtn": return placeOrder();
    case "pinUse": return locateMe();
    case "pinPick": return showPinMap();
    case "upiRefBtn": return submitUpiRef();
    case "payNowBtn": return startOnlinePay(S.lastOrder);
    case "toCodBtn": return S.lastOrder && switchToCod(S.lastOrder.id);
    case "gLogin": if (!$("#lAgree").checked) return setErr("fAgree", t("agreeErr")); ss.set("af_agree", CONSENT_V); return googleLogin();
    case "resendBtn": return sendCode(S.loginEmail);
    case "changeEmail": S.loginStep = "start"; return renderLogin();
    case "logoutBtn": return logout();
    case "accRetry": return loadAccount(true);
    case "topupPay": return startTopup();
    case "memBack": S.memPlan = null; S.accTab = "wallet"; return renderAccount();
    case "installBtn": case "ibBtn": return doInstall();
    case "instNowBtn": return promptInstall();
  }
});
$("#ov").addEventListener("click", () => closeLayer());
document.addEventListener("change", e => { if (e.target.name === "dmode") return setMode(e.target.value); if (e.target.name === "pstore") { S.pickStore = +e.target.value; return; } if (e.target.id === "cPhone") refreshQuote(); if (e.target.id === "useWallet") { store.set("af_usew", e.target.checked); updateBill(); } if (e.target.name === "pay" && !placing) { const b = $("#placeBtn"); if (b) b.textContent = placeLabel(totals().total); } });
document.addEventListener("change", e => {
  if (e.target.name === "plan") { S.memPlan = e.target.value; renderAccount(); }
  if (e.target.id === "sortSel") { S.sort = e.target.value; renderGrid(); }
});
document.addEventListener("submit", e => {
  e.preventDefault();
  if (e.target.id === "emailForm") {
    const v = $("#lEmail").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return setErr("fEmail", t("errEmail"));
    if (!$("#lAgree").checked) return setErr("fAgree", t("agreeErr"));
    setErr("fEmail", ""); setErr("fAgree", ""); ss.set("af_agree", CONSENT_V); S.loginEmail = v; sendCode(v);
  }
  if (e.target.id === "codeForm") { const c = $("#lCode").value.replace(/\D/g, ""); if (c.length < 6) return setErr("fCode", t("errCode")); verifyCode(c); }
  if (e.target.id === "profForm") saveProfile();
});
document.addEventListener("input", e => {
  if (e.target.classList.contains("q-in")) {
    S.q = e.target.value; $$(".q-in").forEach(i => { if (i !== e.target) i.value = S.q; });
    renderCats(); renderGrid();
    clearTimeout(S._qs); S._qs = setTimeout(() => { if (S.q && $("#shop").getBoundingClientRect().top > innerHeight * .6) $("#shop").scrollIntoView({ behavior: "smooth" }); }, 500);
  }
  if (e.target.id === "lCode") e.target.value = e.target.value.replace(/\D/g, "");
});
document.addEventListener("keydown", e => { if (e.key === "Escape") { if (layers.length) closeLayer(); else if ($("#pdp").classList.contains("open")) closePdp(); else if ($("#story").classList.contains("open")) closeStory(); } });
addEventListener("popstate", () => { if (location.hash !== "#story") closeStory(true); if (/^#[pr]\//.test(location.hash)) { if (location.hash.startsWith("#p/")) { S.pdpRecipe = null; if (S.pdp) { renderPdp(); } else routeHash(); } else routeHash(); } else closePdp(true); });
addEventListener("storage", e => { if (e.key === "af_cart") { S.cart = store.get("af_cart", {}); renderGrid(); renderCartUI(); } });

/* ---------------- PWA install ---------------- */
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: minimal-ui)").matches || navigator.standalone === true || store.get("af_installed", false);
function updateInstallUI() { const b = $("#ibar"); if (b) b.hidden = isInstalled(); }
function canPrompt() { return !!window.__bip; }
function renderInstNow() {
  const box = $("#instNow"); if (!box) return;
  box.innerHTML = canPrompt() ? `<button class="btn btn-g btn-block" type="button" id="instNowBtn" style="margin:6px 0 10px">📲 ${t("ihNow")}</button><p class="sub">${t("ihOr")}</p>` : "";
}
document.addEventListener("af-can-install", () => { updateInstallUI(); renderInstNow(); });
addEventListener("appinstalled", () => { store.set("af_installed", true); window.__bip = null; updateInstallUI(); if ($("#instSheet").classList.contains("open")) closeLayer($("#instSheet")); toast(t("installed")); });
async function promptInstall() {
  const ev = window.__bip; if (!ev) return false;
  window.__bip = null;
  ev.prompt();
  const r = await ev.userChoice.catch(() => null);
  if (r && r.outcome === "accepted") { store.set("af_installed", true); updateInstallUI(); if ($("#instSheet").classList.contains("open")) closeLayer($("#instSheet")); }
  renderInstNow();
  return true;
}
async function doInstall() {
  if (await promptInstall()) return;
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const inApp = /Instagram|FBAN|FBAV|wv\)|WhatsApp/i.test(ua);
  const steps = inApp ? t("ihInApp") : ios ? t("ihIos") : /Android/i.test(ua) ? t("ihAndroid") : t("ihDesktop");
  $("#instSteps").innerHTML = steps.split("|").map(x => `<li>${x}</li>`).join("");
  renderInstNow();
  openLayer($("#instSheet"));
}
matchMedia("(display-mode: standalone)").addEventListener?.("change", updateInstallUI);

/* ---------------- boot ---------------- */
function readAuthErrorFromUrl() {
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.replace(/^#/, ""));
  const err = q.get("error_description") || h.get("error_description");
  if (err) { setTimeout(() => toast(/expired|invalid/i.test(err) ? t("errCode") : t("errGeneric")), 400); history.replaceState(null, "", location.pathname); }
}
async function boot() {
  S.loginEmail = store.get("af_login_email", "");
  applyLang();
  initStage();
  updateInstallUI();
  readAuthErrorFromUrl();
  Promise.allSettled([loadProducts(), loadStorefront()]).then(() => requestAnimationFrame(() => window.afHideSplash && window.afHideSplash()));
  if (sb) loadRecipes();
  showCookieBar();
  if (!sb) return;
  track("visit");
  sb.auth.onAuthStateChange((event, session) => {
    // defer: never call Supabase inside this callback directly
    setTimeout(() => {
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        if (!S.session || S.session.user.id !== session.user.id) onSignedIn(session); else S.session = session;
        if (/[?&]code=/.test(location.search)) history.replaceState(null, "", location.pathname + location.hash);
      } else if (session && event === "TOKEN_REFRESHED") S.session = session;
      else if (event === "SIGNED_OUT") { S.session = null; S.profile = null; $("#accDot").hidden = true; if ($("#fest")) winterGreet($("#fest"), S.lang, ""); }
    }, 0);
  });
  if (location.hash === "#story") openStory();
}
boot();
})();
