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
  products: store.get("af_products", null) || window.PRODUCTS,
  cat: "all", q: "", sort: "rel",
  loaded: false,
  session: null, profile: null, profileErr: false,
  view: "cart", lastOrder: null,
  loginStep: "start", loginEmail: "", resendAt: 0, afterLogin: null,
  accTab: "orders", accData: null, accLoading: false, accErr: false, memPlan: null
};
const t = (k, vars) => { let s = (T[S.lang] && T[S.lang][k]) ?? T.en[k] ?? k; if (vars) for (const [a, b] of Object.entries(vars)) s = s.replace("{" + a + "}", b); return s; };
const pname = p => (S.lang === "hi" ? p.name_hi : p.name_en) || p.name_en;
const oname = o => (S.lang === "hi" ? o.hi : o.en) || o.en;
const defOpt = p => p.options.find(o => o.def) || p.options[0];
const pct = o => o.mrp && o.mrp > o.price ? Math.round((o.mrp - o.price) * 100 / o.mrp) : 0;
const wa = msg => `https://wa.me/${C.whatsapp}?text=${encodeURIComponent(msg)}`;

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
function track(kind, item) {
  if (!sb) return;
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
  $("#nextSlot").textContent = new Date().getHours() < C.eveningCutoffHour ? t("nextToday") : t("nextTomorrow");
  renderFaq(); renderCats(); renderGrid(); renderCartUI(); renderHarvest(); renderSocial();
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
      .select("id,name_en,name_hi,price,mrp,kit,active,sort,options,category,image,farm,tag_en,tag_hi")
      .eq("active", true).order("sort"), 2);
    if (error) throw error;
    const list = (data || []).filter(p => Array.isArray(p.options) && p.options.length);
    if (list.length) { S.products = list; store.set("af_products", list); }
  } catch (e) { console.warn("Using saved product list", e); }
  S.loaded = true;
  // drop cart lines whose product/option no longer exists
  let dropped = false;
  for (const key of Object.keys(S.cart)) if (!lineInfo(key)) { delete S.cart[key]; dropped = true; }
  if (dropped) saveCart();
  renderCats(); renderGrid(); renderCartUI(); renderHarvest(); initStage();
  if (/^#[pr]\//.test(location.hash)) routeHash();
}
function lineInfo(key) {
  const [id, k] = key.split("|");
  const p = S.products.find(x => x.id === id); if (!p) return null;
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
  return list;
}

/* ---------------- shop rendering ---------------- */
function renderCats() {
  const nav = $("#cats"); if (!nav) return;
  const counts = id => id === "all" ? S.products.length : id === "farm" ? S.products.filter(p => p.farm).length : S.products.filter(p => p.category === id).length;
  nav.innerHTML = window.CATS.filter(c => counts(c.id) > 0).map(c =>
    `<button type="button" class="cat" data-cat="${c.id}" aria-current="${S.cat === c.id && !S.q}"><img src="assets/${c.img}" alt="" loading="lazy" width="48" height="48"><span>${esc(c[S.lang])}</span></button>`).join("");
}
function qtyOf(id) { return Object.entries(S.cart).filter(([k]) => k.startsWith(id + "|")); }
function btnFor(p) {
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
  const off = pct(o);
  return `<article class="pc" data-pid="${p.id}">
    <a class="pim" href="#p/${p.id}" data-pdp="${p.id}" aria-label="${t("pdView")}: ${esc(pname(p))}">${pic(p)}
      ${off ? `<span class="rib">${off}%<br>${t("off")}</span>` : ""}
      ${p.farm ? `<span class="farm"><svg class="i"><use href="#leaf"/></svg>${t("ourFarm")}</span>` : ""}</a>
    <span class="eta"><svg class="i"><use href="#clock"/></svg>${esc(slotShort())}</span>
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
  const note = `<div class="note"><svg class="i" style="color:var(--leaf)"><use href="#sprout"/></svg><span>${t("noteFarm")}</span></div>`;
  if (!S.loaded && !list.length) { grid.innerHTML = note + Array(5).fill('<div class="pc skel"><div class="pim"></div><h4>…</h4><span class="q">…</span></div>').join(""); return; }
  grid.innerHTML = note + (list.length ? list.map(cardHTML).join("") : `<div class="empty-s">${t("noResults")}</div>`);
}
function refreshCard(id) {
  const el = $(`.pc[data-pid="${id}"]`); const p = S.products.find(x => x.id === id);
  if (el && p) { el.outerHTML = cardHTML(p); }
}
function renderHarvest() {
  const el = $("#harvestList"); if (!el) return;
  el.textContent = S.products.filter(p => p.farm).slice(0, 3).map(pname).join(" · ") || "—";
}
function renderFaq() {
  $("#faqList").innerHTML = window.FAQ.map((f, i) => `<details${i === 0 ? " open" : ""}><summary>${esc(f[S.lang][0])}<svg class="i"><use href="#chev"/></svg></summary><p>${esc(f[S.lang][1])}</p></details>`).join("");
}
function renderSocial() {
  const items = [];
  if (C.instagram) items.push(`<li><a href="${esc(C.instagram)}" target="_blank" rel="noopener">Instagram</a></li>`);
  if (C.facebook) items.push(`<li><a href="${esc(C.facebook)}" target="_blank" rel="noopener">Facebook</a></li>`);
  items.push(`<li><a href="${wa("Hi Annadata Fresh Mart!")}" target="_blank" rel="noopener">WhatsApp</a></li>`);
  $("#socialList").innerHTML = items.join("");
  $("#waFab").href = wa("Hi Annadata Fresh Mart! I want to order vegetables.");
  $("#mapLink").href = C.mapLink;
}

/* ---------------- slots ---------------- */
function slotOptions() {
  const now = new Date(), d = n => { const x = new Date(now); x.setDate(x.getDate() + n); return x.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }); };
  const list = [];
  if (now.getHours() < C.eveningCutoffHour) list.push({ v: `${d(0)}, 6–8 PM`, l: t("slotToday") });
  list.push({ v: `${d(1)}, 6–8 AM`, l: t("slotMorning") }, { v: `${d(1)}, 6–8 PM`, l: t("slotTomEve") });
  return list;
}
const slotShort = () => slotOptions()[0].l;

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
    sub += info.o.price * q; mrp += (info.o.mrp || info.o.price) * q; count += q; kit = kit || !!info.p.kit;
  }
  const q = S.quote && S.quote.sub === sub ? S.quote : null;
  const fee = sub === 0 ? 0 : q ? q.fee : (freeLeft() > 0 || sub >= C.freeDeliveryAbove ? 0 : C.deliveryCharge);
  return { sub, mrp, fee, total: sub + fee, count, kit, lines: Object.keys(S.cart).length };
}
function renderCartUI() {
  const tt = totals();
  $("#cartBtnTxt").innerHTML = tt.lines ? `${tt.count} ${tt.count === 1 ? t("item") : t("items")}<small class="num">${fmt(tt.sub)}</small>` : t("cart");
  const bar = $("#mbar");
  const show = tt.lines > 0 && !document.body.classList.contains("lock");
  bar.classList.toggle("show", show);
  document.body.classList.toggle("has-cart", tt.lines > 0);
  for (const mn of [$("#mcartN"), $("#pdCartN")]) if (mn) { mn.hidden = !tt.count; mn.textContent = tt.count; }
  $("#mbarTotal").textContent = fmt(tt.sub);
  $("#mbarSmall").textContent = `${tt.count} ${tt.count === 1 ? t("item") : t("items")} · ` + deliveryHint(tt.sub).replace("🎉 ", "");
  $("#mbarProg").style.width = (freeLeft() > 0 ? 100 : Math.min(100, Math.round(tt.sub * 100 / C.freeDeliveryAbove))) + "%";
}

/* ---------------- option sheet ---------------- */
let sheetPid = null;
function openSheet(pid) { sheetPid = pid; renderSheet(pid); openLayer($("#optSheet")); const pp = S.products?.find?.(x => x.id === pid); track("view_item", pp ? pp.name_en : pid); }
function renderSheet(pid) {
  const p = S.products.find(x => x.id === pid); if (!p) return;
  $("#optTitle").textContent = pname(p);
  $("#optSub").textContent = p.kit ? t("kitNote") : t("chooseQty");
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
    ${tt.mrp > tt.sub ? `<div class="row"><span class="save">${t("youSave")}</span><span class="save num">${fmt(tt.mrp - tt.sub)}</span></div>` : ""}</div>`;
  const fpct = freeLeft() > 0 ? 100 : Math.min(100, Math.round(tt.sub * 100 / C.freeDeliveryAbove));
  const hint = `<div class="hint"><svg class="i"><use href="#truck"/></svg><span style="flex:1">${deliveryHint(tt.sub)}<span class="hprog"><i style="width:${fpct}%"></i></span></span></div>`;
  if (S.view === "cart") {
    $("#cartTitle").textContent = t("cart");
    body.innerHTML = hint + `<div class="box">` + Object.entries(S.cart).map(([key, q]) => {
      const { p, o } = lineInfo(key);
      return `<div class="line"><img src="${imgSrc(p)}" alt=""><div><b>${esc(pname(p))}</b><small>${esc(oname(o))}</small><div class="lp num">${fmt(o.price * q)}${o.mrp > o.price ? `<s>${fmt(o.mrp * q)}</s>` : ""}</div></div>
        <div class="stp"><button type="button" data-dec="${key}" aria-label="−">−</button><span class="num">${q}</span><button type="button" data-inc="${key}" aria-label="+">+</button></div></div>`;
    }).join("") + `</div>` + (tt.kit ? `<div class="kit"><svg class="i"><use href="#gift"/></svg>${t("kitLine")}<em>${t("free")}</em></div>` : "") + bill;
    foot.innerHTML = `<button class="btn btn-p btn-block" type="button" id="toCheckout">${S.session ? t("proceed") : t("loginToOrder")} · <span class="num">${fmt(tt.total)}</span></button>
      <p class="msg"><a class="linkbtn" href="${wa(waOrderText())}" target="_blank" rel="noopener">${t("orWhatsApp")}</a></p>`;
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
  payOpts.push(`<label class="opt${bal < tt.total ? " dis" : ""}"><input type="radio" name="pay" value="wallet" ${bal < tt.total ? "disabled" : ""}><span><b>${t("payWallet")}</b><small>${bal < tt.total ? t("payWalletLow", { n: bal.toLocaleString("en-IN") }) : t("payWalletS", { n: bal.toLocaleString("en-IN") })}</small></span></label>`);
  body.innerHTML = `<form id="coForm" novalidate>
    <div class="box"><h5>${t("deliverTo")}</h5>
      <div class="f" id="fName"><label for="cName">${t("name")}</label><input id="cName" autocomplete="name" value="${esc(pr.full_name || saved.name || "")}"><span class="err"></span></div>
      <div class="f" id="fPhone"><label for="cPhone">${t("phone")}</label><input id="cPhone" inputmode="numeric" maxlength="10" autocomplete="tel-national" placeholder="98XXXXXXXX" value="${esc(pr.phone || saved.phone || "")}"><span class="err"></span></div>
      <div class="f" id="fAddr"><label for="cAddr">${t("address")}</label><textarea id="cAddr" rows="2" autocomplete="street-address">${esc(pr.address || saved.address || "")}</textarea><span class="err"></span></div>
      <div class="f"><label for="cLand">${t("landmark")}</label><input id="cLand" value="${esc(pr.landmark || saved.landmark || "")}"></div>
      <div class="pinbox${S.pin ? " ok" : ""}" id="pinBox"><b>${t("pinTitle")}</b>
        <div class="pinbtns"><button type="button" class="btn btn-w" id="pinUse">${t("pinUse")}</button><button type="button" class="linkbtn" id="pinPick">${t("pinPick")}</button></div>
        <div id="pinMap" class="pinmap" hidden></div><small id="pinMsg">${S.pin ? t("pinHelp") : t("pinWhy")}</small><span class="err" id="pinErr"></span></div>
    </div>
    <div class="box"><h5>${t("slot")}</h5><div class="opts">${slots.map((s, i) => `<label class="opt"><input type="radio" name="slot" value="${esc(s.v)}" ${i === 0 ? "checked" : ""}><span><b>${esc(s.l)}</b><small>${esc(s.v)}</small></span></label>`).join("")}</div></div>
    <div class="box"><h5>${t("pay")}</h5><div class="opts">${payOpts.join("")}</div></div>
    ${bill}</form>`;
  foot.innerHTML = `<button class="btn btn-g btn-block" type="button" id="placeBtn">${placeLabel(tt.total)}</button><p class="msg err" id="placeErr" hidden></p>${C.razorpay ? `<p class="rzpnote" id="rzpNote">🔒 ${t("payRzpSecure")}</p>` : ""}`;
  if (S.pin) showPinMap(); else refreshQuote();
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
  pinMarker = L.marker(c || AFMap.SIKAR, { draggable: true, icon: AFMap.icon("home"), keyboard: true, title: t("pinTitle") }).addTo(pinMap);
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
  navigator.geolocation.getCurrentPosition(
    pos => showPinMap([pos.coords.latitude, pos.coords.longitude]),
    () => { $("#pinMsg").textContent = t("pinDenied"); showPinMap(); },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
}
async function refreshQuote() {
  if (!sb) return;
  const seq = ++qSeq, sub = totals().sub; if (!sub) return;
  const phone = ($("#cPhone")?.value || "").replace(/\D/g, "").slice(-10);
  let data = null;
  try { ({ data } = await sb.rpc("delivery_quote", { p_sub: sub, p_lat: S.pin ? S.pin[0] : null, p_lng: S.pin ? S.pin[1] : null, p_phone: /^[6-9]\d{9}$/.test(phone) ? phone : null })); } catch {}
  if (seq !== qSeq || !data) return;
  S.quote = { ...data, sub };
  if (S.session && typeof data.free_left === "number") S.freeLeft = data.free_left;
  updateBill();
}
function updateBill() {
  const tt = totals(), btn = $("#placeBtn");
  const f = $("#billFee"); if (f) f.innerHTML = tt.fee ? fmt(tt.fee) : `<span class="save">${t("free")}</span>`;
  const tot = $("#billTotal"); if (tot) tot.textContent = fmt(tt.total);
  const k = $("#billKm"); if (k) k.textContent = S.quote && S.quote.km != null && S.view === "checkout" ? t("distKm", { n: S.quote.km, s: S.quote.store || "" }) : "";
  const oa = !!(S.quote && S.quote.out_of_area);
  if (btn && !placing) { btn.textContent = placeLabel(tt.total); btn.disabled = oa; }
  if (oa && $("#pinMsg")) $("#pinMsg").textContent = t("outArea");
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
  const put = (k, ll, kind) => { if (!ll) return; if (trk.mk[k]) trk.mk[k].setLatLng(ll); else trk.mk[k] = L.marker(ll, { icon: AFMap.icon(kind) }).addTo(trk.map); };
  if (data.lat) put("home", [data.lat, data.lng], "home");
  if (data.store) put("store", [data.store.lat, data.store.lng], "store");
  const r = data.rider;
  if (r) put("rider", [r.lat, r.lng], "rider");
  $("#trackSub").textContent = data.status === "delivered" ? t("st_delivered") + " ✓" : r ? t("trackOn", { n: r.name || t("trackRider") }) + (data.lat ? " · " + t("trackAway", { n: AFMap.km([r.lat, r.lng], [data.lat, data.lng]).toFixed(1) }) : "") : t("trackWait");
  $("#trackUpd").textContent = r ? t("trackUpd", { s: new Date(r.at).toLocaleTimeString(S.lang === "hi" ? "hi-IN" : "en-IN", { hour: "numeric", minute: "2-digit" }) }) : "";
  const pts = Object.values(trk.mk).map(m => m.getLatLng());
  if (pts.length && (!trk.fitted || r)) { trk.map.fitBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 17 }); trk.fitted = true; }
  if (data.status === "delivered" || data.status === "cancelled") clearInterval(trk.timer);
}
function waOrderText(order) {
  const lines = order ? order.items.map(i => `• ${i.name} (${i.opt}) × ${i.qty} = ₹${i.price * i.qty}`)
    : Object.entries(S.cart).map(([key, q]) => { const { p, o } = lineInfo(key); return `• ${p.name_en} (${o.en}) × ${q} = ₹${o.price * q}`; });
  const tt = order ? { sub: order.subtotal, fee: order.fee, total: order.total } : totals();
  return `🥬 *${order ? "Order #" + order.id : "New order"} – Annadata Fresh Mart*\n\n${lines.join("\n")}\n\nItems: ₹${tt.sub}\nDelivery: ${tt.fee ? "₹" + tt.fee : "FREE"}\n*Total: ₹${tt.total}*` +
    (order ? `\n\nName: ${order.name}\nPhone: ${order.phone}\nAddress: ${order.address}\nSlot: ${order.slot}\nPayment: ${order.pay}` : "\n\nName:\nAddress:\nSlot (6–8 AM / 6–8 PM):");
}
function setErr(id, msg) { const f = $("#" + id); f.classList.toggle("bad", !!msg); f.querySelector(".err").textContent = msg || ""; }
let placing = false;
async function placeOrder() {
  if (placing) return;
  const name = $("#cName").value.trim(), phone = $("#cPhone").value.replace(/\D/g, "").slice(-10), address = $("#cAddr").value.trim(), landmark = $("#cLand").value.trim();
  setErr("fName", name ? "" : t("errName")); setErr("fPhone", /^[6-9]\d{9}$/.test(phone) ? "" : t("errPhone")); setErr("fAddr", address ? "" : t("errAddr"));
  if (!name || !/^[6-9]\d{9}$/.test(phone) || !address) { $("#coForm .bad input, #coForm .bad textarea")?.focus(); return; }
  store.set("af_checkout", { name, phone, address, landmark });
  if (!S.session) { S.afterLogin = "checkout"; return openLogin(); }
  if (!S.pin) { $("#pinErr").textContent = t("pinNeed"); $("#pinBox").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
  if (S.quote && S.quote.out_of_area) { $("#pinMsg").textContent = t("outArea"); return; }
  const slot = $("input[name=slot]:checked").value, pay = $("input[name=pay]:checked")?.value || "cod";
  const items = Object.entries(S.cart).map(([key, qty]) => { const [id, opt] = key.split("|"); return { id, opt, qty }; });
  let ref = ss.get("af_order_ref"); if (!ref) { ref = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2)); ss.set("af_order_ref", ref); }
  const btn = $("#placeBtn"), errEl = $("#placeErr");
  placing = true; btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${t("placing")}`; errEl.hidden = true;
  try {
    const { data, error } = await sb.rpc("place_order", { p_items: items, p_slot: slot, p_pay: pay, p_name: name, p_phone: phone, p_address: address, p_landmark: landmark, p_client_ref: ref, p_lat: S.pin[0], p_lng: S.pin[1] });
    if (error) throw error;
    ss.del("af_order_ref");
    S.lastOrder = { ...data, name, phone, address, slot, pay, payLabel: pay };
    if (typeof data.free_left === "number") S.freeLeft = data.free_left;
    S.cart = {}; saveCart();
    if (S.profile) { S.profile.balance = data.balance ?? S.profile.balance; Object.assign(S.profile, { full_name: name, phone, address, landmark }); }
    S.accData = null;
    track("order");
    S.view = "done"; renderDrawer(); renderGrid(); renderCartUI();
    if (pay === "online") startOnlinePay(S.lastOrder);
  } catch (e) {
    const m = String(e?.message || "");
    let msg = errText(e);
    if (m.includes("OUT_OF_AREA")) msg = t("outArea");
    else if (m.includes("BAD_LOCATION")) msg = t("pinNeed");
    else if (m.includes("LOW_BALANCE")) msg = t("payWalletLow", { n: (S.profile?.balance || 0) });
    else if (m.includes("ITEM_UNAVAILABLE")) { msg = t("errGeneric"); await loadProducts(); }
    else if (m.includes("BAD_DETAILS")) msg = t("errAddr");
    else if (m.includes("LOGIN_REQUIRED") || e?.code === "PGRST301") { S.afterLogin = "checkout"; openLogin(); }
    errEl.textContent = msg; errEl.hidden = false;
    btn.disabled = false; btn.textContent = placeLabel(totals().total);
  } finally { placing = false; }
}
function renderDone() {
  const o = S.lastOrder; if (!o) { S.view = "cart"; return renderDrawer(); }
  const online = o.pay === "online", due = online && !o.paid;
  $("#cartTitle").textContent = due ? t("payPendingTitle") : t("orderPlaced");
  const upi = o.pay === "upi" && C.upiId && !o.upiDone;
  const upiLink = `upi://pay?pa=${encodeURIComponent(C.upiId)}&pn=${encodeURIComponent(C.upiName)}&am=${o.total}&cu=INR&tn=${encodeURIComponent("Annadata order " + o.id)}`;
  $("#cartBody").innerHTML = (due ? `<div class="done"><div class="tick wait">₹</div><h4>${t("payPendingTitle")}</h4>
    <p><b>${t("orderNo", { n: o.id })}</b> · <span class="num">${fmt(o.total)}</span><br>${t("payPendingSub")}</p></div>
    <div class="box"><button class="btn btn-g btn-block" type="button" id="payNowBtn" data-pay-order="${o.id}">${t("payNowBtn", { n: o.total.toLocaleString("en-IN") })}</button>
      <button class="btn btn-w btn-block" type="button" id="toCodBtn" style="margin-top:8px">${t("payCodInstead")}</button><p class="msg err" id="payErr" hidden></p></div>`
    : `<div class="done"><div class="tick"><svg class="i"><use href="#check"/></svg></div><h4>${t("orderPlaced")}</h4>
    <p><b>${t("orderNo", { n: o.id })}</b> · <span class="num">${fmt(o.total)}</span><br>${esc(t("orderPlacedSub", { slot: o.slot }))}</p>${online ? `<p class="paidok">✓ ${t("paidOk", { n: o.total.toLocaleString("en-IN") })}</p>` : ""}</div>`) + `
    ${upi ? `<div class="box"><h5>${t("upiPayTitle")}</h5><a class="btn btn-g btn-block" href="${upiLink}">${t("upiPayBtn", { n: o.total })}</a>
      <div class="f" style="margin-top:12px" id="fRef"><label for="upiRef">${t("upiRef")}</label><input id="upiRef" inputmode="numeric" maxlength="22"><span class="err"></span></div>
      <button class="btn btn-o btn-block" type="button" id="upiRefBtn">${t("upiRefBtn")}</button></div>` : ""}
    <div class="box">${o.items.map(i => `<div class="row"><span>${esc(i.name)} (${esc(i.opt)}) × ${i.qty}</span><b class="num">${fmt(i.price * i.qty)}</b></div>`).join("")}
      <div class="row tot"><span>${t("grandTotal")}</span><span class="num">${fmt(o.total)}</span></div></div>`;
  $("#cartFoot").innerHTML = `<a class="btn btn-p btn-block" href="${wa(waOrderText(o))}" target="_blank" rel="noopener"><svg class="i"><use href="#wa"/></svg>${t("sendWa")}</a>
    <p class="msg"><button class="linkbtn" type="button" data-close data-goto-shop>${t("continueShop")}</button> · <button class="linkbtn" type="button" data-open-orders>${t("viewOrders")}</button></p>`;
}
/* ---------------- Razorpay online payment ---------------- */
function placeLabel(total) {
  const pay = $("input[name=pay]:checked")?.value;
  return t(pay === "online" ? "payAndPlace" : "placeOrder", { n: Number(total || 0).toLocaleString("en-IN") });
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
  const b = $("#payNowBtn"); if (b) { b.disabled = on; b.innerHTML = on ? `<span class="spin"></span>${t("payOpening")}` : t("payNowBtn", { n: (S.lastOrder?.total || 0).toLocaleString("en-IN") }); }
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
  toast(t("paidOk", { n: o.total.toLocaleString("en-IN") }));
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
function renderLogin() {
  const b = $("#loginBody");
  if (S.loginStep === "start") {
    b.innerHTML = `<h3 id="loginTitle">${t("loginTitle")}</h3><p class="sub">${t("loginSub")}</p>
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
    const { data, error } = await sb.auth.verifyOtp({ email: S.loginEmail, token: code, type: "email" });
    if (error) throw error;
    await onSignedIn(data.session);
  } catch (e) {
    const m = String(e?.message || "");
    setErr("fCode", e?.status === 429 || /rate/i.test(m) ? t("errRate") : (!navigator.onLine || /fetch/i.test(m)) ? t("errNet") : t("errCode"));
    btn.disabled = false; btn.textContent = t("verify");
  }
}
async function googleLogin() {
  if (!sb) return loginErr(t("errNet"));
  ss.set("af_after_login", S.afterLogin || "");
  const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } } });
  if (error) loginErr(errText(error));
}
async function loadProfile() {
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
  await loadFreeLeft();
  S.loginStep = "start";
  if ($("#loginModal").classList.contains("open")) closeLayer($("#loginModal"));
  if (first) toast(t("welcome", { n: (S.profile?.full_name || session.user.email || "").split(" ")[0].split("@")[0] }));
  const next = S.afterLogin || ss.get("af_after_login"); S.afterLogin = null; ss.del("af_after_login");
  if (next === "checkout" && totals().lines) openCart("checkout");
  else if (next === "membership") openAccount("wallet", true);
  else if (next === "orders") openAccount("orders");
  if ($("#cartDrawer").classList.contains("open")) renderDrawer();
  if ($("#accDrawer").classList.contains("open")) renderAccount();
}
async function logout() {
  try { await sb.auth.signOut({ scope: "local" }); } catch {}
  S.session = null; S.profile = null; S.accData = null; $("#accDot").hidden = true;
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
      withRetry(() => sb.from("orders").select("id,items,total,pay_method,status,paid,slot,created_at,status_times").eq("user_id", uid).order("created_at", { ascending: false }).limit(30), 2),
      withRetry(() => sb.from("wallet_txns").select("amount,kind,note,created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(30), 2),
      withRetry(() => sb.from("membership_requests").select("plan,amount,credit,status,created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(10), 2)
    ]);
    S.accData = { orders: o.data || [], txns: w.data || [], reqs: m.data || [] };
  } catch (e) { console.warn(e); S.accErr = true; }
  S.accLoading = false; renderAccount();
}
const chipCls = s => s === "delivered" ? "ok" : s === "cancelled" ? "no" : "wait";
const dt = s => new Date(s).toLocaleDateString(S.lang === "hi" ? "hi-IN" : "en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
function renderAccount() {
  const b = $("#accBody"); if (!b) return;
  if (!S.session) { b.innerHTML = `<div class="empty"><svg class="i"><use href="#user"/></svg><p>${t("loginSub")}</p><button class="btn btn-p" type="button" data-login style="margin-top:14px">${t("loginTitle")}</button></div>`; return; }
  const p = S.profile || {}, nm = p.full_name || (p.email || "").split("@")[0];
  const head = `<div class="acc-hd"><span class="avatar">${esc((nm || "A")[0].toUpperCase())}</span><div><b>${esc(nm)}</b><small>${esc(p.email || S.session.user.email || "")}</small></div></div>
    <div class="bal"><div><small>${t("balance")}</small><b class="num">${fmt(p.balance || 0)}</b></div><button class="btn btn-g" style="min-height:42px;padding:0 16px;font-size:15px" type="button" data-mem-start>${t("memBtn")}</button></div>
    <div class="tabs" role="tablist">${["orders", "wallet", "profile"].map(k => `<button type="button" role="tab" data-tab="${k}" aria-selected="${S.accTab === k}">${t("tab" + k[0].toUpperCase() + k.slice(1))}</button>`).join("")}</div>`;
  let body = "";
  if (S.memPlan) body = memberHTML();
  else if (S.accTab === "profile") body = `<form id="profForm" class="box" novalidate>
      <div class="f"><label for="pName">${t("name")}</label><input id="pName" autocomplete="name" value="${esc(p.full_name || "")}"></div>
      <div class="f" id="fPPhone"><label for="pPhone">${t("phone")}</label><input id="pPhone" inputmode="numeric" maxlength="10" value="${esc(p.phone || "")}"><span class="err"></span></div>
      <div class="f"><label for="pAddr">${t("address")}</label><textarea id="pAddr" rows="2">${esc(p.address || "")}</textarea></div>
      <div class="f"><label for="pLand">${t("landmark")}</label><input id="pLand" value="${esc(p.landmark || "")}"></div>
      <button class="btn btn-p btn-block" type="submit" id="profSave">${t("save")}</button></form>
      <button class="btn btn-w btn-block" type="button" id="logoutBtn">${t("logout")}</button>`;
  else if (S.accLoading && !S.accData) body = `<p class="msg">${t("loadingAcc")}</p>`;
  else if (S.accErr && !S.accData) body = `<div class="empty"><p>${t("loadErr")}</p><button class="btn btn-o" type="button" id="accRetry" style="margin-top:12px">${t("retry")}</button></div>`;
  else if (S.accTab === "orders") {
    const os = S.accData?.orders || [];
    body = os.length ? os.map(orderCard).join("")
      : `<div class="empty"><svg class="i"><use href="#bag"/></svg><p>${t("noOrders")}</p></div>`;
  } else {
    const tx = S.accData?.txns || [], rq = S.accData?.reqs || [];
    body = (rq.length ? `<div class="box">${rq.map(r => `<div class="tx"><span>${r.plan === "parivar" ? "Parivar" : "Saathi"} · ${fmt(r.amount)}</span><span class="chip ${r.status === "approved" ? "ok" : r.status === "rejected" ? "no" : "wait"}">${esc(r.status)}</span></div>`).join("")}</div>` : "") +
      (tx.length ? `<div class="box">${tx.map(x => `<div class="tx"><span>${esc(x.note || x.kind)}<br><small style="color:var(--ink-3)">${dt(x.created_at)}</small></span><span class="num ${x.amount > 0 ? "pos" : ""}">${x.amount > 0 ? "+" : "−"}${fmt(Math.abs(x.amount))}</span></div>`).join("")}</div>` : `<div class="empty"><svg class="i"><use href="#wallet"/></svg><p>${t("noTx")}</p></div>`);
  }
  b.innerHTML = head + body;
}
function orderCard(o) {
  const steps = ["placed", "confirmed", "out_for_delivery", "delivered"];
  const cur = o.status === "awaiting_payment" ? 0 : steps.indexOf(o.status);
  const st = o.status_times || {};
  const when = st.delivered ? t("deliveredOn", { d: dt(st.delivered) }) : t("deliveryOn", { s: o.slot || "" });
  const track = o.status === "cancelled" ? "" : `<div class="trk"><span class="bar" style="width:${Math.max(0, cur) * 25.3}%"></span>${steps.map((k, i) => `<div class="st ${i < cur || (i === cur && k === "delivered") ? "done" : i === cur ? "now" : ""}"><i>${i < cur || (i === cur && k === "delivered") ? "✓" : ""}</i>${t("tr" + (i + 1))}</div>`).join("")}</div>`;
  const due = o.status === "awaiting_payment" && o.pay_method === "online" && !o.paid;
  const msg = (o.status !== "delivered" ? `<div class="msgline">${due ? t("m_awaiting_online") : t("m_" + o.status)}</div>` : "") +
    (due ? `<button class="btn btn-g btn-block" type="button" data-paynow="${o.id}" data-amt="${o.total}" style="margin-top:10px">${t("payNowBtn", { n: Number(o.total).toLocaleString("en-IN") })}</button><button class="linkbtn" type="button" data-tocod="${o.id}" style="margin-top:6px;font-size:14px">${t("payCodInstead")}</button>` : "") + (o.status === "out_for_delivery" ? `<button class="btn btn-g btn-block" type="button" data-track="${o.id}" style="margin-top:10px">${t("trackLive")}</button>` : "");
  const rep = S.reportFor === o.id ? `<div class="f" style="margin-top:10px"><textarea id="repText" rows="3" placeholder="${esc(t("reportPh"))}"></textarea><span class="err" id="repErr"></span></div><button class="btn btn-p btn-block" type="button" data-rep-send="${o.id}">${t("reportSend")}</button>`
    : `<p style="margin-top:8px"><button class="linkbtn" type="button" data-rep="${o.id}" style="font-size:14px">${t("report")}</button></p>`;
  return `<div class="ord"><div class="t"><b>#${o.id} · <span class="num">${fmt(o.total)}</span></b><span class="chip ${chipCls(o.status)}">${t("st_" + o.status)}${o.status === "delivered" ? " ✓" : ""}</span></div>
    <p>${esc((o.items || []).map(i => `${i.name}${i.opt ? " (" + i.opt + ")" : ""} × ${i.qty}`).join(", "))}</p><p>${esc(when)}</p>${track}${msg}${rep}</div>`;
}
async function sendReport(id) {
  const v = ($("#repText")?.value || "").trim();
  if (v.length < 5) { $("#repErr").textContent = t("reportShort"); return; }
  const { error } = await sb.rpc("submit_complaint", { p_order: id, p_message: v });
  if (error) { $("#repErr").textContent = errText(error); return; }
  S.reportFor = null; toast(t("reportOk")); renderAccount();
}
function memberHTML() {
  const amt = S.memPlan === "parivar" ? 10000 : 5000;
  const link = `upi://pay?pa=${encodeURIComponent(C.upiId)}&pn=${encodeURIComponent(C.upiName)}&am=${amt}&cu=INR&tn=${encodeURIComponent("Annadata membership")}`;
  return `<div class="box"><h5>${t("memBuyTitle")}</h5><div class="opts">
    <label class="opt"><input type="radio" name="plan" value="saathi" ${S.memPlan !== "parivar" ? "checked" : ""}><span><b>${t("memPlanS")}</b></span></label>
    <label class="opt"><input type="radio" name="plan" value="parivar" ${S.memPlan === "parivar" ? "checked" : ""}><span><b>${t("memPlanP")}</b></span></label></div></div>
    ${C.upiId ? `<div class="box"><p style="font-size:14.5px;color:var(--ink-2);margin-bottom:10px">${t("memPayNote")}</p>
      <a class="btn btn-g btn-block" href="${link}">${t("upiPayBtn", { n: amt.toLocaleString("en-IN") })}</a>
      <div class="f" id="fMRef" style="margin-top:12px"><label for="mRef">${t("upiRef")}</label><input id="mRef" inputmode="numeric" maxlength="22"><span class="err"></span></div>
      <button class="btn btn-p btn-block" type="button" id="memSubmit">${t("upiRefBtn")}</button></div>`
    : `<div class="box"><p style="font-size:14.5px;color:var(--ink-2);margin-bottom:12px">${t("memSoon")}</p><a class="btn btn-p btn-block" target="_blank" rel="noopener" href="${wa(`Hi! I want to start the ${S.memPlan === "parivar" ? "Parivar (₹10,000)" : "Saathi (₹5,000)"} membership.`)}"><svg class="i"><use href="#wa"/></svg>${t("memAsk")}</a></div>`}
    <p class="msg"><a class="linkbtn" href="membership.html">${t("memTerms")}</a> · <button class="linkbtn" type="button" id="memBack">${t("tabWallet")}</button></p>`;
}
async function submitMembership() {
  const ref = $("#mRef").value.replace(/\s/g, "");
  if (ref.length < 6) return setErr("fMRef", t("upiRef"));
  const btn = $("#memSubmit"); btn.disabled = true;
  try { const { error } = await sb.rpc("request_membership", { p_plan: S.memPlan, p_upi_ref: ref }); if (error) throw error; toast(t("memSent")); S.memPlan = null; S.accTab = "wallet"; loadAccount(true); }
  catch (e) { setErr("fMRef", String(e?.message || "").includes("TOO_MANY") ? t("errRate") : errText(e)); btn.disabled = false; }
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
  return `<picture><source type="image/webp" srcset="assets/products/${info.img}.webp"><img src="assets/products/${info.img}.jpg" alt="${alt}" ${lazy ? 'loading="lazy" decoding="async"' : ""} width="${w}" height="${w}"${cls ? ` class="${cls}"` : ""}></picture>`;
}
const imgSrc = p => PI(p.id) ? `assets/products/${PI(p.id).img}.jpg` : `assets/${p.image}`;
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
  const o = S.pdpOpt[p.id] ? p.options.find(x => x.k === S.pdpOpt[p.id]) : defOpt(p);
  const key = p.id + "|" + o.k, q = S.cart[key] || 0;
  return q ? `<div class="stp big"><button type="button" data-dec="${key}" aria-label="−">−</button><span class="num">${q}</span><button type="button" data-inc="${key}" aria-label="+">+</button></div>`
    : `<button type="button" class="btn btn-p addbig" data-addkey="${key}">${t("add")}</button>`;
}
function renderPdp() {
  const box = $("#pdpBody"); if (!box || !S.pdp) return;
  if (S.pdpRecipe) return renderRecipe();
  const p = S.products.find(x => x.id === S.pdp); if (!p) return;
  const info = PI(p.id), L = info ? info[S.lang] || info.en : null;
  const o = S.pdpOpt[p.id] ? p.options.find(x => x.k === S.pdpOpt[p.id]) : defOpt(p);
  const off = pct(o);
  const opts = p.options.map(x => { const xo = pct(x); return `<button type="button" class="sz${x.k === o.k ? " on" : ""}" data-pdopt="${p.id}|${x.k}"><b>${esc(oname(x))}</b><span class="num">${fmt(x.price)}${x.mrp > x.price ? ` <s>${fmt(x.mrp)}</s>` : ""}</span>${xo ? `<em>${xo}% ${t("off")}</em>` : ""}</button>`; }).join("");
  const nut = info ? `<h4>${t("pdNut")}</h4><div class="nut"><div><b>${info.nut.kcal}</b><span>${t("kcal")}</span></div><div><b>${info.nut.p} g</b><span>${t("protein")}</span></div><div><b>${info.nut.f} g</b><span>${t("fat")}</span></div><div><b>${info.nut.c} g</b><span>${t("carbs")}</span></div></div>` : "";
  const sim = S.products.filter(x => x.id !== p.id && (PI(x.id)?.kind === info?.kind || x.category === p.category)).concat(S.products.filter(x => x.id !== p.id)).filter((x, i, a) => a.indexOf(x) === i).slice(0, 8);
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

/* ---------------- toast ---------------- */
function toast(m) { const el = $("#toast"); el.textContent = m; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2200); }

/* ---------------- events ---------------- */
document.addEventListener("click", e => {
  const el = e.target.closest("button,a,[data-cat]"); if (!el) { if (e.target.id === "ov") closeLayer(); return; }
  const d = el.dataset;
  if (d.add) { const p = S.products.find(x => x.id === d.add); if (!p) return; if (p.options.length > 1) openSheet(p.id); else setQty(p.id + "|" + p.options[0].k, 1); return; }
  if (d.pdp) { e.preventDefault(); return openPdp(d.pdp); }
  if (d.recipe) { e.preventDefault(); return openRecipe(d.recipe); }
  if (d.pdopt) { const [pid, k] = d.pdopt.split("|"); S.pdpOpt[pid] = k; return renderPdp(); }
  if ("closePdp" in d) { e.preventDefault(); if (S.pdpRecipe) { history.back(); return; } closePdp(); if ("gotoShop" in d) setTimeout(() => $("#shop").scrollIntoView({ behavior: "smooth" }), 350); return; }
  if (d.addkey) return setQty(d.addkey, 1);
  if (d.inc) return setQty(d.inc, (S.cart[d.inc] || 0) + 1);
  if (d.dec) return setQty(d.dec, (S.cart[d.dec] || 0) - 1);
  if (d.sheet) return openSheet(d.sheet);
  if (d.cat) { S.cat = d.cat; S.q = ""; $$(".q-in").forEach(i => i.value = ""); renderCats(); renderGrid(); if (matchMedia("(max-width:900px)").matches) $("#shop").scrollIntoView({ behavior: "smooth" }); return; }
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
  if ("memStart" in d) { S.memPlan = "saathi"; return renderAccount(); }
  if ("login" in d) { closeLayer($("#accDrawer")); return openLogin(); }
  if (d.tab) { S.accTab = d.tab; S.memPlan = null; return renderAccount(); }
  switch (el.id) {
    case "accBtn": return openAccount("orders");
    case "cartBack": S.view = "cart"; return renderDrawer();
    case "toCheckout": if (!S.session) { S.afterLogin = "checkout"; return openLogin(); } S.view = "checkout"; track("checkout"); return renderDrawer();
    case "placeBtn": return placeOrder();
    case "pinUse": return locateMe();
    case "pinPick": return showPinMap();
    case "upiRefBtn": return submitUpiRef();
    case "payNowBtn": return startOnlinePay(S.lastOrder);
    case "toCodBtn": return S.lastOrder && switchToCod(S.lastOrder.id);
    case "gLogin": return googleLogin();
    case "resendBtn": return sendCode(S.loginEmail);
    case "changeEmail": S.loginStep = "start"; return renderLogin();
    case "logoutBtn": return logout();
    case "accRetry": return loadAccount(true);
    case "memSubmit": return submitMembership();
    case "memBack": S.memPlan = null; S.accTab = "wallet"; return renderAccount();
    case "installBtn": case "ibBtn": return doInstall();
    case "instNowBtn": return promptInstall();
  }
});
$("#ov").addEventListener("click", () => closeLayer());
document.addEventListener("change", e => { if (e.target.id === "cPhone") refreshQuote(); if (e.target.name === "pay" && !placing) { const b = $("#placeBtn"); if (b) b.textContent = placeLabel(totals().total); } });
document.addEventListener("change", e => {
  if (e.target.name === "plan") { S.memPlan = e.target.value; renderAccount(); }
  if (e.target.id === "sortSel") { S.sort = e.target.value; renderGrid(); }
});
document.addEventListener("submit", e => {
  e.preventDefault();
  if (e.target.id === "emailForm") {
    const v = $("#lEmail").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return setErr("fEmail", t("errEmail"));
    setErr("fEmail", ""); S.loginEmail = v; sendCode(v);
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
function updateInstallUI() { $("#ibar").hidden = isInstalled(); }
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
  loadProducts();
  if (!sb) return;
  track("visit");
  sb.auth.onAuthStateChange((event, session) => {
    // defer: never call Supabase inside this callback directly
    setTimeout(() => {
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        if (!S.session || S.session.user.id !== session.user.id) onSignedIn(session); else S.session = session;
        if (/[?&]code=/.test(location.search)) history.replaceState(null, "", location.pathname + location.hash);
      } else if (session && event === "TOKEN_REFRESHED") S.session = session;
      else if (event === "SIGNED_OUT") { S.session = null; S.profile = null; $("#accDot").hidden = true; }
    }, 0);
  });
  if (location.hash === "#story") openStory();
}
boot();
})();
