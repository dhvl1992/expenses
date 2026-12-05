// =========================================================
// Expenses — app code (plain JS, no build step)
// Read top to bottom:
//   1. Setup        2. Start + login      3. Router (one section at a time)
//   4. Data         5. Overview           6. Transactions list
//   7. Add / edit form                    8. Small helpers
// Debug: open the browser console — every load / save is logged with "[exp]".
// =========================================================

// ================= 1. Setup =================
// Same website as MyBrain, so its login (saved in this browser) works here.
// Key is public by design; database rules only return YOUR rows (see supabase-tables.sql).
const SB_URL = "https://yncbwqhytcxkqrlonkkk.supabase.co";
const SB_KEY = "sb_publishable_Sf-aeTSLVtF1aR2-KUSWMA_ecVQidxd";
const TABLE = "exp_transactions";

// Default categories (editable in Settings later — Phase 7)
const CATEGORIES = {
  expense:    ["Food & Dining", "Groceries", "Fuel & Travel", "Bills & Recharge", "Shopping", "Health", "Education",
               "Home & Family", "Entertainment", "Gifts & Donations", "Other"],
  income:     ["Salary", "Interest", "Other income"],
  investment: ["SIP / Mutual fund", "ETF", "Stocks", "PPF / NPS", "FD / RD"],
  transfer:   ["Own account"],
};
const PAYEE_LABEL = { expense: "Paid to", income: "Received from", investment: "Invested in", transfer: "To account" };

const VIEWS = ["overview", "spending", "transactions", "trends", "import", "settings", "more", "form"];
const MORE_VIEWS = ["trends", "import", "settings", "more"]; // these light up "More" on the phone tab bar

let db = null;
let month = thisMonth();          // "2026-12" — month shown in Overview + Transactions
const cache = {};                 // "2026-12" → rows of that month (cleared after any save)
let typeFilter = "";              // Transactions filter
let editing = null;               // row being edited (null = adding new)
let formType = "expense";

const $ = (id) => document.getElementById(id);
const log = (...a) => console.log("[exp]", ...a);

// ================= 2. Start + login =================
start();

async function start() {
  try {
    if (!window.supabase) await loadScript("/mybrain/vendor/supabase.js"); // MyBrain's own copy, no outside CDN
    db = supabase.createClient(SB_URL, SB_KEY, { auth: { autoRefreshToken: false } }); // MyBrain keeps the login fresh
    const { data: { session } } = await db.auth.getSession();
    $("boot").classList.add("hidden");
    if (!session) { log("not logged in"); $("login").classList.remove("hidden"); return; }
    log("logged in as", session.user.email);
    $("side").classList.remove("hidden");
    $("tabs").classList.remove("hidden");
    wireEvents();
    route();
  } catch (e) {
    console.error("[exp] start failed", e);
    $("boot").textContent = "Couldn't start: " + e.message;
  }
}

function wireEvents() {
  window.addEventListener("hashchange", route);

  // "+" sheet
  document.querySelectorAll("[data-open=add]").forEach((b) => b.addEventListener("click", () => $("sheet").classList.remove("hidden")));
  $("sheet").addEventListener("click", (e) => {
    if (e.target === $("sheet") || e.target.closest("[data-close]") || e.target.closest("a")) $("sheet").classList.add("hidden");
  });

  // Month switchers (one in Overview, one in Transactions)
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-step]");
    if (!b) return;
    month = addMonths(month, Number(b.dataset.step));
    route();
  });

  // Transactions: type filter + search
  $("typeFilter").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    typeFilter = b.dataset.type;
    $("typeFilter").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    renderTransactions();
  });
  $("search").addEventListener("input", () => renderTransactions());
  $("list").addEventListener("click", (e) => {
    const r = e.target.closest("[data-id]"); if (r) location.hash = "#edit/" + r.dataset.id;
  });

  // Form
  $("formType").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (b) setFormType(b.dataset.type);
  });
  $("form").addEventListener("submit", saveForm);
  $("fDelete").addEventListener("click", deleteRow);
}

// ================= 3. Router: one section at a time =================
// #overview, #spending, #transactions, #trends, #import, #settings, #more, #add/expense, #edit/<id>
async function route() {
  const [name, arg] = (location.hash.slice(1) || "overview").split("/");
  const view = name === "add" || name === "edit" ? "form" : VIEWS.includes(name) ? name : "overview";
  log("route", name, arg || "");

  document.querySelectorAll("section[data-view]").forEach((s) => s.classList.toggle("hidden", s.dataset.view !== view));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const n = a.dataset.nav;
    a.classList.toggle("on", n === view || (n === "more" && MORE_VIEWS.includes(view) && a.closest("#tabs")));
  });
  window.scrollTo(0, 0);

  document.querySelectorAll("[data-month]").forEach((m) => (m.innerHTML = monthBar()));
  if (view === "overview") await renderOverview();
  if (view === "transactions") await renderTransactions();
  if (view === "form") await openForm(name, arg);
}

function monthBar() {
  const last = month >= thisMonth();
  return `<button data-step="-1" aria-label="Previous month">‹</button><b>${monthName(month)}</b>
          <button data-step="1" aria-label="Next month" ${last ? "disabled" : ""}>›</button>`;
}

// ================= 4. Data =================
async function loadMonth(m) {
  if (cache[m]) return cache[m];
  const from = m + "-01", to = addMonths(m, 1) + "-01";
  const { data, error } = await db.from(TABLE).select("*")
    .gte("txn_date", from).lt("txn_date", to)
    .order("txn_date", { ascending: false }).order("txn_time", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (error) { console.error("[exp] load", m, error); throw error; }
  log("loaded", m, data.length, "rows");
  cache[m] = data;
  return data;
}

// Income − Expense = Savings. Refunds reduce expense. Transfers count nowhere.
function totals(rows) {
  const t = { income: 0, expense: 0, investment: 0 };
  for (const r of rows) {
    const a = Number(r.amount);
    if (r.type === "income") t.income += a;
    if (r.type === "investment") t.investment += a;
    if (r.type === "expense") t.expense += r.is_refund ? -a : a;
  }
  t.savings = t.income - t.expense;
  t.rate = t.income > 0 ? (t.savings / t.income) * 100 : null;
  return t;
}

// ================= 5. Overview =================
async function renderOverview() {
  $("tiles").innerHTML = "";
  let rows;
  try { rows = await loadMonth(month); }
  catch (e) { $("overviewNote").textContent = "Couldn't load: " + e.message; return; }
  const t = totals(rows);
  $("tiles").innerHTML = [
    tile("Income", rs(t.income)),
    tile("Expense", rs(t.expense)),
    tile("Invested", rs(t.investment)),
    tile("Savings rate", t.rate == null ? "–" : Math.round(t.rate) + "%"),
  ].join("");
  $("overviewNote").textContent = rows.length
    ? `${rows.length} entries this month. Spending breakdown comes in Phase 5.`
    : "No entries this month yet. Tap ＋ to add one.";
}
const tile = (k, v) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div></div>`;

// ================= 6. Transactions list =================
async function renderTransactions() {
  let rows;
  try { rows = await loadMonth(month); }
  catch (e) { $("list").innerHTML = `<p class="note">Couldn't load: ${esc(e.message)}</p>`; return; }

  const q = $("search").value.trim().toLowerCase();
  const shown = rows.filter((r) =>
    (!typeFilter || r.type === typeFilter) &&
    (!q || [r.payee, r.category, r.note, r.account].join(" ").toLowerCase().includes(q)));

  if (!shown.length) { $("list").innerHTML = `<p class="empty">${rows.length ? "Nothing matches." : "No entries this month."}</p>`; return; }

  // Group by date: one inset card per day
  const byDay = {};
  shown.forEach((r) => (byDay[r.txn_date] ||= []).push(r));
  $("list").innerHTML = Object.entries(byDay).map(([d, list]) => `
    <p class="label day">${dayName(d)}</p>
    <div class="card list-card">${list.map(txnRow).join("")}</div>`).join("");
}

function txnRow(r) {
  const sign = r.type === "income" || r.is_refund ? "+" : r.type === "expense" ? "−" : "";
  const cls = r.type === "income" || r.is_refund ? "in" : r.type === "transfer" ? "mute" : "";
  const who = r.payee || r.category || r.type;
  const sub = [r.category || "Needs review", r.type === "investment" ? "Invested" : r.type === "transfer" ? "Transfer" : "",
               r.source === "paytm" ? "Paytm" : ""].filter(Boolean).join(" · ");
  return `<div class="row txn" data-id="${r.id}">
    <div class="who"><b>${esc(who)}</b><small>${esc(sub)}</small></div>
    <span class="amt ${cls}">${sign}${rs(r.amount)}</span></div>`;
}

// ================= 7. Add / edit form =================
async function openForm(name, arg) {
  $("formErr").classList.add("hidden");
  $("fDelete").classList.add("hidden");
  $("fDelete").dataset.armed = "";
  $("fDelete").textContent = "Delete";

  if (name === "edit") {
    editing = Object.values(cache).flat().find((r) => r.id === arg) || null;
    if (!editing) { // opened by link / reload: fetch it
      const { data, error } = await db.from(TABLE).select("*").eq("id", arg).maybeSingle();
      if (error) console.error("[exp] load one", error);
      editing = data;
    }
    if (!editing) { showErr("This entry no longer exists."); return; }
    $("formTitle").textContent = "Edit";
    $("fDelete").classList.remove("hidden");
    setFormType(editing.type, editing.category);
    $("fAmount").value = editing.amount;
    $("fDate").value = editing.txn_date;
    $("fPayee").value = editing.payee;
    $("fAccount").value = editing.account;
    $("fNote").value = editing.note;
  } else {
    editing = null;
    $("formTitle").textContent = "Add";
    $("form").reset();
    setFormType(CATEGORIES[arg] ? arg : "expense");
    $("fDate").value = today();
    setTimeout(() => $("fAmount").focus(), 50);
  }
  // Account suggestions from entries already loaded
  const accts = [...new Set(Object.values(cache).flat().map((r) => r.account).filter(Boolean))];
  $("accounts").innerHTML = accts.map((a) => `<option value="${esc(a)}">`).join("");
}

function setFormType(type, keepCategory) {
  formType = type;
  $("formType").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.type === type));
  const cats = CATEGORIES[type].slice();
  if (keepCategory && !cats.includes(keepCategory)) cats.unshift(keepCategory); // keep an old/custom category
  $("fCategory").innerHTML = (keepCategory === "" ? `<option value="">Needs review</option>` : "") +
    cats.map((c) => `<option ${c === keepCategory ? "selected" : ""}>${esc(c)}</option>`).join("");
  $("fCatLabel").classList.toggle("hidden", type === "transfer");
  $("fPayeeLabel").textContent = PAYEE_LABEL[type];
}

async function saveForm(e) {
  e.preventDefault();
  const amount = Number($("fAmount").value);
  if (!(amount > 0)) return showErr("Enter an amount above 0.");
  if (!$("fDate").value) return showErr("Pick a date.");

  const row = {
    type: formType,
    amount: Math.round(amount * 100) / 100,
    txn_date: $("fDate").value,
    category: formType === "transfer" ? "Own account" : $("fCategory").value,
    payee: $("fPayee").value.trim(),
    account: $("fAccount").value.trim(),
    note: $("fNote").value.trim(),
  };
  $("fSave").disabled = true;
  let res;
  if (editing) {
    res = await db.from(TABLE).update({ ...row, updated_at: new Date().toISOString() }).eq("id", editing.id);
  } else {
    res = await db.from(TABLE).insert({ ...row, source: "manual", ext_id: "man-" + crypto.randomUUID() });
  }
  $("fSave").disabled = false;
  if (res.error) { console.error("[exp] save", res.error); return showErr("Couldn't save: " + res.error.message); }
  log(editing ? "updated" : "added", row);
  clearCache();
  month = row.txn_date.slice(0, 7);          // jump to the month of what you just saved
  location.hash = "#transactions";
}

// Two taps to delete: first tap arms, second tap deletes
async function deleteRow() {
  const b = $("fDelete");
  if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Tap again to delete"; return; }
  const { error } = await db.from(TABLE).delete().eq("id", editing.id);
  if (error) { console.error("[exp] delete", error); return showErr("Couldn't delete: " + error.message); }
  log("deleted", editing.id);
  clearCache();
  location.hash = "#transactions";
}

function showErr(msg) { $("formErr").textContent = msg; $("formErr").classList.remove("hidden"); }
function clearCache() { Object.keys(cache).forEach((k) => delete cache[k]); }

// ================= 8. Small helpers =================
function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = fail; document.head.appendChild(s); });
}
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function rs(v) { return "₹" + Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 }); }
function today() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
function thisMonth() { return today().slice(0, 7); }
function addMonths(m, n) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + n, 1);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}
function monthName(m) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}
function dayName(d) {
  const [y, mo, da] = d.split("-").map(Number);
  return new Date(y, mo - 1, da).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}
