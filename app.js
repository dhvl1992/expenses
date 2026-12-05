// =========================================================
// Expenses — app code (plain JS, no build step)
// Read top to bottom:
//   1. Setup        2. Start + login      3. Router (one section at a time)
//   4. Data         5. Overview           6. Transactions list
//   7. Add / edit form                    8. Import Paytm file (reader is in import.js)
//   9. Categories: rules, keywords, review                         10. Small helpers
// Debug: open the browser console — every load / save is logged with "[exp]".
// =========================================================

// ================= 1. Setup =================
// Same website as MyBrain, so its login (saved in this browser) works here.
// Key is public by design; database rules only return YOUR rows (see supabase-tables.sql).
const SB_URL = "https://yncbwqhytcxkqrlonkkk.supabase.co";
const SB_KEY = "sb_publishable_Sf-aeTSLVtF1aR2-KUSWMA_ecVQidxd";
const TABLE = "exp_transactions";

// Categories (editable in Settings later — Phase 7). One test for each: is the money gone for good?
//   gone for good           → expense
//   comes back / settles    → transfer (counts nowhere)
const CATEGORIES = {
  expense:    ["Food & Dining", "Groceries", "Fuel & Commute", "Travel & Trips", "Bills & Recharge", "Subscriptions",
               "Shopping", "Health", "Insurance", "Education", "Home & Family", "Functions & Festivals", "Entertainment",
               "Gifts & Help", "Cash spends", "Other"],
  income:     ["Salary", "Interest", "Other income"],
  investment: ["SIP / Mutual fund", "ETF", "Stocks", "PPF / NPS", "FD / RD"],
  transfer:   ["Own account", "Friends (lend / settle)"],
};
const CATEGORY_HELP = {
  "Subscriptions": "OTT, DTH, apps, cloud — things you can cancel",
  "Travel & Trips": "Trips. If someone pays back their share, mark that as money back here",
  "Cash spends": "Paying back cash you borrowed and already spent",
  "Insurance": "Health, car, term insurance premiums",
  "Functions & Festivals": "Pooja, weddings, Diwali — one-off events. Keeps your normal month clean",
  "Gifts & Help": "Money given that won't come back",
  "Friends (lend / settle)": "Money that will come back, or settling a loan — not spending",
};

// STRONG keywords beat Paytm tags — only where Paytm is reliably wrong for you:
//   Netflix / Google Play / Tata Play / ChatGPT → Paytm says "Entertainment"/"Bill Payments"; they are Subscriptions (cancellable)
//   Indian Railways (local / UTS)               → Paytm says "Travel"; it's the daily train = commute
const STRONG = [
  ["Subscriptions",    /tata ?play|tatasky|netflix|hotstar|disney|spotify|youtube|prime ?video|amazon ?prime|zee5|sonyliv|jiocinema|google ?one|google ?play|colab|icloud|apple\.com|wynk|gaana|chatgpt|openai|anthropic|claude|canva|notion/],
  ["Fuel & Commute",   /indian railways|\buts\b|fastag/],
  ["Insurance",        /ergo|insurance|\blic\b|life ?insurance|star ?health|policybazaar|acko|digit ?general/],
];
// Normal keywords: used only when a row has no usable Paytm tag. First match wins.
const KEYWORDS = [
  ["Food & Dining",    /swiggy|zomato|domino|pizza|kfc|mcdonald|burger|cafe|coffee|restaurant|dhaba|bakery|bake\b|sweets|dabeli|dhokla|khaman|snacks|ice ?cream|kulfi|starbucks|jabsons/],
  ["Groceries",        /blinkit|zepto|bigbasket|instamart|dmart|avenue supermarts|jiomart|kirana|grocery|provision|general store|departmental|super ?store|dairy|diary|amul|milk|vegetable|grain/],
  ["Fuel & Commute",   /petrol|hpcl|iocl|indian ?oil|bharat ?petroleum|bpcl|bp mobility|fuel|shell|toll|parking|rapido|uber|ola\b|tyre|motors?\b/],
  ["Travel & Trips",   /irctc|redbus|makemytrip|goibibo|cleartrip|ixigo|indigo|air ?india|oyo|booking.?com|airbnb|adventure|hospitality/],
  ["Bills & Recharge", /jio|airtel|vodafone|\bvi\b|bsnl|electricity|energy|vij|dgvcl|mgvcl|ugvcl|pgvcl|torrent|gujarat gas|adani gas|gtpl|broadband|recharge|bill ?pay/],
  ["Shopping",         /amazon|flipkart|myntra|meesho|ajio|nykaa|croma|reliance ?digital|decathlon|jockey|lenskart|maple|emporium|mens wear|toys|mobile gallery|hardware|diy/],
  ["Health",           /pharma|medical|medico|chemist|hospital|clinic|apollo|1mg|netmeds|diagnostic|lab\b|dr\.? /],
  ["Education",        /udemy|coursera|nptel|iit |book|stationery|school|university|exam/],
];

const PAYEE_LABEL = { expense: "Paid to", income: "Received from", investment: "Invested in", transfer: "To account" };

const VIEWS = ["overview", "spending", "transactions", "review", "trends", "import", "settings", "more", "form", "group"];
const MORE_VIEWS = ["trends", "import", "settings", "more", "review", "group"]; // these light up "More" on the phone tab bar

let db = null;
let month = thisMonth();          // "2026-12" — month shown in Overview + Transactions
const cache = {};                 // "2026-12" → rows of that month (cleared after any save)
let typeFilter = "";              // Transactions filter
let editing = null;               // row being edited (null = adding new)
let formType = "expense";
let userId = null;
let pending = null;               // Paytm rows waiting for "Save" on the Import screen
let rules = {};                   // payee_key → { type, category }  (your "always use this" choices)
let reviewRows = null;            // rows with no category yet (cleared after any save)
let groupKey = null;              // payee being reviewed on the #review/<key> screen
let groupType = "expense";
let spView = "category";         // Spending: which of the 5 views
let myCats = {};                  // your own categories { expense: ["Pet care"], … } — saved in exp_settings (private)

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
    userId = session.user.id;
    $("side").classList.remove("hidden");
    $("tabs").classList.remove("hidden");
    wireEvents();
    await Promise.all([loadRules(), loadSettings()]);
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

  // Spending: 5 views + tap a row to drill down
  $("spView").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    spView = b.dataset.sp;
    $("spView").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    renderSpending();
  });
  $("spBody").addEventListener("click", (e) => {
    const t = e.target.closest("[data-toggle]");
    if (t) { t.parentElement.classList.toggle("open"); return; }
    const g = e.target.closest("[data-search]");
    if (g) showTransactions(g.dataset.search);
  });

  // Review: one payee at a time
  $("reviewList").addEventListener("click", (e) => {
    const g = e.target.closest("[data-group]"); if (g) location.hash = "#review/" + encodeURIComponent(g.dataset.group);
  });
  $("groupType").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (b) setGroupType(b.dataset.type);
  });
  $("groupCategory").addEventListener("change", showCategoryHelp);
  $("fCategory").addEventListener("change", () => $("fNewCat").classList.toggle("hidden", $("fCategory").value !== NEW));
  $("fNewCat").querySelector("button").addEventListener("click", () => addCategory(formType, $("fCategory"), $("fNewCat")));
  $("gNewCat").querySelector("button").addEventListener("click", () => addCategory(groupType, $("groupCategory"), $("gNewCat")));
  $("groupSave").addEventListener("click", saveGroup);
  $("groupRows").addEventListener("click", (e) => {
    const r = e.target.closest("[data-id]"); if (r) location.hash = "#edit/" + r.dataset.id;
  });

  // Import
  $("file").addEventListener("change", readFile);
  $("preview").addEventListener("click", (e) => {
    if (e.target.closest("#importSave")) saveImport();
    if (e.target.closest("#importCancel")) { pending = null; $("preview").innerHTML = ""; }
  });
}

// ================= 3. Router: one section at a time =================
// #overview, #spending, #transactions, #trends, #import, #settings, #more, #add/expense, #edit/<id>
async function route() {
  const [name, arg] = (location.hash.slice(1) || "overview").split("/");
  const view = name === "add" || name === "edit" ? "form" : name === "review" && arg ? "group" : VIEWS.includes(name) ? name : "overview";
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
  if (view === "spending") await renderSpending();
  if (view === "form") await openForm(name, arg);
  if (view === "review") await renderReview();
  if (view === "group") await openGroup(decodeURIComponent(arg));
  updateReviewBadge();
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
    ? `${rows.length} entries this month. See Spending for where it went.`
    : "No entries this month yet. Tap ＋ to add one.";
  const todo = (await loadReview()).length;
  $("reviewCard").classList.toggle("hidden", !todo);
  $("reviewCard").querySelector("span").textContent = `${todo} payment${todo === 1 ? "" : "s"} need a category`;
}
const tile = (k, v) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div></div>`;

// ================= 5b. Spending: where does the money go? =================
// Only expenses count. Money back (refunds, a cousin's share) is subtracted from the same category/payee.
// 5 questions, 5 views:
//   Category  — which kind of spending is biggest?
//   Payee     — who gets most of my money?
//   Leaks     — small payments I don't notice, but that add up (≥ 4 times, ≤ ₹300 each)
//   Rising    — what is growing vs my usual (avg of the 3 months before)?
//   Repeats   — what charges me every month (subscriptions, bills)? Looks back 6 months.
const LEAK_MIN_COUNT = 4, LEAK_MAX_AVG = 300, RISE_MIN = 300, REPEAT_MIN_MONTHS = 3;

async function renderSpending() {
  $("spBody").innerHTML = "";
  const months = [0, -1, -2, -3, -4, -5].map((n) => addMonths(month, n));   // this month + 5 before
  let byMonth;
  try { byMonth = await Promise.all(months.map(loadMonth)); }
  catch (e) { $("spSummary").textContent = "Couldn't load: " + e.message; return; }
  const spend = (rows) => rows.filter((r) => r.type === "expense");
  const cur = spend(byMonth[0]);
  const total = sumNet(cur);
  $("spSummary").textContent = cur.length ? `${rs(total)} spent in ${monthName(month)}.` : "";
  if (!cur.length && spView !== "repeats") { $("spBody").innerHTML = `<p class="empty">No spending this month.</p>`; return; }

  if (spView === "category") return spCategory(cur, total);
  if (spView === "payee") return spPayee(cur, total);
  if (spView === "leaks") return spLeaks(cur, total);
  if (spView === "rising") return spRising(cur, byMonth.slice(1, 4).map(spend));
  if (spView === "repeats") return spRepeats(byMonth.map(spend), months);
}

const net = (r) => (r.is_refund ? -1 : 1) * Number(r.amount);
const sumNet = (rows) => rows.reduce((a, r) => a + net(r), 0);
const payeeOf = (r) => r.payee || r.payee_key || "(no name)";
function groupBy(rows, keyFn) {
  const g = {};
  rows.forEach((r) => { const k = keyFn(r); (g[k] ||= { key: k, total: 0, n: 0, rows: [] }); g[k].total += net(r); g[k].n += r.is_refund ? 0 : 1; g[k].rows.push(r); });
  return Object.values(g).sort((a, b) => b.total - a.total);
}
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);

// One bar row: name, amount, % — bar length = share of the biggest row
function barRow(name, amount, max, right, sub, attrs = "") {
  const w = max > 0 ? Math.max(2, (Math.max(amount, 0) / max) * 100) : 0;
  return `<div class="bar-row" ${attrs}>
    <div class="bar-top"><span class="bar-name">${esc(name)}</span><span class="bar-val">${rs(amount)}${right ? ` <small>${right}</small>` : ""}</span></div>
    <div class="bar"><i style="width:${w}%"></i></div>
    ${sub ? `<small class="bar-sub">${sub}</small>` : ""}</div>`;
}

function spCategory(cur, total) {
  const groups = groupBy(cur, (r) => r.category || "Needs review").filter((g) => g.total > 0);
  const max = groups[0]?.total || 0;
  $("spBody").innerHTML = `<div class="card bars">${groups.map((g) => {
    const top = groupBy(g.rows, payeeOf).filter((p) => p.total > 0).slice(0, 5);
    return `<div class="drill">
      ${barRow(g.key, g.total, max, pct(g.total, total) + "%", "", `data-toggle role="button" tabindex="0"`)}
      <div class="drill-body">
        ${top.map((p) => `<div class="mini" data-search="${esc(p.key)}"><span>${esc(p.key)} <small>${p.n}×</small></span><span>${rs(p.total)}</span></div>`).join("")}
        <a class="mini link" data-search="${esc(g.key === "Needs review" ? "" : g.key)}">See all ${g.n} payments ›</a>
      </div></div>`;
  }).join("")}</div>
  <p class="sub">Tap a category to see who got the money.</p>`;
}

function spPayee(cur, total) {
  const groups = groupBy(cur, payeeOf).filter((g) => g.total > 0).slice(0, 25);
  const max = groups[0]?.total || 0;
  $("spBody").innerHTML = `<div class="card bars">${groups.map((g) =>
    barRow(g.key, g.total, max, pct(g.total, total) + "%", `${g.n} payment${g.n === 1 ? "" : "s"} · ${esc(g.rows[0].category || "Needs review")}`, `data-search="${esc(g.key)}" role="button" tabindex="0"`)
  ).join("")}</div><p class="sub">Top 25 payees. Tap one to see each payment.</p>`;
}

function spLeaks(cur, total) {
  const leaks = groupBy(cur, payeeOf).filter((g) => g.n >= LEAK_MIN_COUNT && g.total / g.n <= LEAK_MAX_AVG && g.total > 0);
  if (!leaks.length) { $("spBody").innerHTML = `<p class="empty">No leaks this month — no small payment repeated ${LEAK_MIN_COUNT}+ times.</p>`; return; }
  const sum = leaks.reduce((a, g) => a + g.total, 0), max = leaks[0].total;
  $("spBody").innerHTML = `
    <div class="tiles"><div class="tile"><div class="k">Small &amp; frequent</div><div class="v">${rs(sum)}</div></div>
      <div class="tile"><div class="k">If every month, a year</div><div class="v">${rs(sum * 12)}</div></div></div>
    <div class="card bars">${leaks.map((g) =>
      barRow(g.key, g.total, max, "", `${g.n} × ~${rs(Math.round(g.total / g.n))} · ${esc(g.rows[0].category || "Needs review")}`, `data-search="${esc(g.key)}" role="button" tabindex="0"`)
    ).join("")}</div>
    <p class="sub">${pct(sum, total)}% of this month's spending came from payments of ₹${LEAK_MAX_AVG} or less, made ${LEAK_MIN_COUNT}+ times. Not all leaks are bad — the daily train is a need. The question is which ones you'd cut.</p>`;
}

function spRising(cur, prev3) {
  const withData = prev3.filter((rows) => rows.length);
  if (withData.length < 2) { $("spBody").innerHTML = `<p class="empty">Needs at least 2 earlier months of data. Import older Paytm files to see this.</p>`; return; }
  // Month not over yet? Compare like with like: day 1–N of this month vs day 1–N of each earlier month.
  // (Scaling a whole month down is wrong: bills and subscriptions all land in the first days.)
  const partial = month === thisMonth();
  const upTo = partial ? today().slice(8, 10) : "31";
  const same = withData.map((rows) => rows.filter((r) => r.txn_date.slice(8, 10) <= upTo));
  const cats = new Set([...cur, ...same.flat()].map((r) => r.category || "Needs review"));
  const rows = [...cats].map((c) => {
    const now = sumNet(cur.filter((r) => (r.category || "Needs review") === c));
    const usual = same.reduce((a, rows_) => a + sumNet(rows_.filter((r) => (r.category || "Needs review") === c)), 0) / same.length;
    return { c, now, usual, diff: now - usual };
  }).filter((x) => Math.abs(x.diff) >= RISE_MIN).sort((a, b) => b.diff - a.diff);
  if (!rows.length) { $("spBody").innerHTML = `<p class="empty">Nothing unusual — every category is within ₹${RISE_MIN} of your usual.</p>`; return; }
  $("spBody").innerHTML = `<div class="card list-card">${rows.map((x) => {
    const up = x.diff > 0, p = x.usual > 0 ? Math.round((x.diff / x.usual) * 100) : null;
    return `<div class="row txn" data-search="${esc(x.c === "Needs review" ? "" : x.c)}">
      <div class="who"><b>${esc(x.c)}</b><small>${rs(x.now)} now · usual ${rs(Math.round(x.usual))}</small></div>
      <span class="trend ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${rs(Math.abs(Math.round(x.diff)))}${p != null ? ` <small>${up ? "+" : ""}${p}%</small>` : ""}</span></div>`;
  }).join("")}</div>
  <p class="sub">Usual = average of the ${withData.length} months before${partial ? `, counting only day 1–${Number(upTo)} of each, because this month isn't over` : ""}. ▲ spending more than usual, ▼ less.</p>`;
}

function spRepeats(monthsRows, months) {
  // Same payee, similar amount, in 3+ of the last 6 months, about once a month → a repeating charge
  const all = monthsRows.flat().filter((r) => !r.is_refund);
  const groups = groupBy(all, payeeOf).map((g) => {
    const seen = new Set(g.rows.map((r) => r.txn_date.slice(0, 7)));
    const amts = g.rows.map((r) => Number(r.amount)).sort((a, b) => a - b);
    const typical = amts[Math.floor(amts.length / 2)];
    const steady = amts[amts.length - 1] <= amts[0] * 1.35 || g.rows[0].category === "Subscriptions";
    return { ...g, seen: seen.size, typical, steady, perMonth: g.n / seen.size, cat: g.rows[0].category };
  }).filter((g) => (g.seen >= REPEAT_MIN_MONTHS && g.steady && g.perMonth <= 1.5) || (g.cat === "Subscriptions" && g.seen >= 1))
    .sort((a, b) => b.typical - a.typical);
  if (!groups.length) { $("spBody").innerHTML = `<p class="empty">No repeating charges found in ${monthName(months[5])} – ${monthName(months[0])}.</p>`; return; }
  const monthly = groups.reduce((a, g) => a + g.typical, 0);
  const max = groups[0].typical;
  $("spBody").innerHTML = `
    <div class="tiles"><div class="tile"><div class="k">Repeating, per month</div><div class="v">${rs(monthly)}</div></div>
      <div class="tile"><div class="k">Per year</div><div class="v">${rs(monthly * 12)}</div></div></div>
    <div class="card bars">${groups.map((g) =>
      barRow(g.key, g.typical, max, "/mo", `${esc(g.cat || "Needs review")} · seen in ${g.seen} of 6 months`, `data-search="${esc(g.key)}" role="button" tabindex="0"`)
    ).join("")}</div>
    <p class="sub">Charges that came back month after month at about the same amount (${monthName(months[5])} – ${monthName(months[0])}), plus anything in Subscriptions. Each one is a fixed cost — check you still need it.</p>`;
}

// Jump to Transactions with a search filled in
function showTransactions(q) {
  $("search").value = q || "";
  typeFilter = "";
  $("typeFilter").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.type === ""));
  location.hash = "#transactions";
}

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
    $("fRefund").checked = !!editing.is_refund;
    $("fAlwaysLabel").classList.toggle("hidden", !editing.payee_key);
    $("fAlways").checked = false;
  } else {
    editing = null;
    $("fAlwaysLabel").classList.add("hidden");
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
  $("fCategory").innerHTML = catOptions(type, keepCategory);
  $("fNewCat").classList.add("hidden");
  $("fPayeeLabel").textContent = PAYEE_LABEL[type];
  $("fRefundLabel").classList.toggle("hidden", type !== "expense");
}

async function saveForm(e) {
  e.preventDefault();
  if ($("fCategory").value === NEW) return showErr("Type the new category name and tap Add first.");
  const amount = Number($("fAmount").value);
  if (!(amount > 0)) return showErr("Enter an amount above 0.");
  if (!$("fDate").value) return showErr("Pick a date.");

  const row = {
    type: formType,
    amount: Math.round(amount * 100) / 100,
    txn_date: $("fDate").value,
    category: $("fCategory").value,
    payee: $("fPayee").value.trim(),
    account: $("fAccount").value.trim(),
    note: $("fNote").value.trim(),
    is_refund: formType === "expense" && $("fRefund").checked,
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
  if (editing?.payee_key && $("fAlways").checked) await saveRule(editing.payee_key, row.type, row.category);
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
function clearCache() { Object.keys(cache).forEach((k) => delete cache[k]); reviewRows = null; }

// ================= 8. Import Paytm file =================
// Read file → find rows → compare with what's saved → preview → Save only the new ones.
// The database also refuses duplicates (unique user_id + ext_id), so a double tap can't double-save.
async function readFile(e) {
  const file = e.target.files[0];
  e.target.value = "";                                   // allow picking the same file again
  if (!file) return;
  pending = null;
  $("preview").innerHTML = `<p class="sub">Reading ${esc(file.name)}…</p>`;
  try {
    const { rows, bad } = parsePaytm(await readSheets(file));
    if (!rows.length) throw new Error("No transactions found in this file.");

    // Same row twice inside the file → keep one
    const seen = new Set(), uniq = rows.filter((r) => !seen.has(r.ext_id) && seen.add(r.ext_id));
    uniq.forEach(categorize);

    const dates = uniq.map((r) => r.txn_date).sort();
    const from = dates[0], to = dates[dates.length - 1];
    const saved = await savedIds(from, to);
    const fresh = uniq.filter((r) => !saved.has(r.ext_id));
    pending = { fresh, to };
    log("import preview", { file: file.name, inFile: rows.length, unique: uniq.length, alreadySaved: uniq.length - fresh.length, fresh: fresh.length });

    const out = fresh.filter((r) => !r.is_refund).reduce((a, r) => a + r.amount, 0);
    const inn = fresh.filter((r) => r.is_refund).reduce((a, r) => a + r.amount, 0);
    $("preview").innerHTML = `
      <p class="label">${esc(file.name)}</p>
      <div class="card list-card">
        <div class="row"><span>Dates</span><span class="muted">${dayName(from)} – ${dayName(to)}</span></div>
        <div class="row"><span>Rows in file</span><span class="muted">${rows.length}</span></div>
        <div class="row"><span>Already saved (skipped)</span><span class="muted">${uniq.length - fresh.length}</span></div>
        <div class="row"><span><b>New</b></span><span><b>${fresh.length}</b></span></div>
        ${fresh.length ? `<div class="row"><span>Money out (new)</span><span>${rs(out)}</span></div>
        <div class="row"><span>Money in (new)</span><span class="amt in">${rs(inn)}</span></div>` : ""}
      </div>
      ${bad.length ? `<p class="label">Skipped ${bad.length} unreadable row(s)</p>
        <div class="card"><ul class="bad">${bad.slice(0, 5).map((b) => `<li>Line ${b.line}: ${esc(b.why)}</li>`).join("")}</ul></div>` : ""}
      <div class="preview-actions">
        ${fresh.length ? `<button class="btn btn-primary" id="importSave">Save ${fresh.length} new entr${fresh.length === 1 ? "y" : "ies"}</button>`
                       : `<p class="sub" style="margin:0">Nothing new — everything in this file is already saved.</p>`}
        <button class="btn" id="importCancel">${fresh.length ? "Cancel" : "Done"}</button>
      </div>
      ${fresh.length ? `<p class="label">New entries${fresh.length > 30 ? " (first 30)" : ""}</p>
        <div class="card list-card">${fresh.slice(0, 30).map(txnRow).join("")}</div>` : ""}`;
  } catch (err) {
    console.error("[exp] import", err);
    $("preview").innerHTML = `<p class="note">${esc(err.message)}</p>`;
  }
}

// ext_ids already saved between two dates (Supabase returns max 1000 rows per call, so page through)
async function savedIds(from, to) {
  const ids = new Set();
  for (let start = 0; ; start += 1000) {
    const { data, error } = await db.from(TABLE).select("ext_id").eq("source", "paytm")
      .gte("txn_date", from).lte("txn_date", to).range(start, start + 999);
    if (error) throw new Error("Couldn't check saved rows: " + error.message);
    data.forEach((r) => ids.add(r.ext_id));
    if (data.length < 1000) return ids;
  }
}

async function saveImport() {
  if (!pending?.fresh.length) return;
  $("importSave").disabled = true;
  $("importSave").textContent = "Saving…";
  const rows = pending.fresh.map(({ _tag, ...r }) => ({ ...r, user_id: userId }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from(TABLE).upsert(rows.slice(i, i + 500), { onConflict: "user_id,ext_id", ignoreDuplicates: true });
    if (error) {
      console.error("[exp] import save", error);
      $("preview").insertAdjacentHTML("afterbegin", `<p class="note">Couldn't save: ${esc(error.message)}. Rows saved so far stay saved; upload again to finish.</p>`);
      $("importSave").disabled = false; $("importSave").textContent = "Try again";
      return;
    }
    log("import saved", Math.min(i + 500, rows.length), "/", rows.length);
  }
  clearCache();
  month = pending.to.slice(0, 7);
  $("preview").innerHTML = `<div class="card"><p style="margin:0 0 var(--s2)"><b>Saved ${rows.length} entries.</b> They show as "Needs review" until they have a category (rules come next).</p>
    <a class="btn btn-primary" style="width:100%" href="#transactions">See transactions</a></div>`;
  pending = null;
}

// ================= 9. Categories: rules, keywords, review =================
// Order: 1) your rule  2) STRONG keyword  3) Paytm tag  4) normal keyword  5) "" = needs review
// Paytm tags come from the shop's registered business type, so they beat our generic words —
// except the few STRONG cases above where Paytm is reliably wrong for you.
function categorize(r) {
  const rule = rules[r.payee_key];
  if (rule) { r.type = rule.type; r.category = rule.category; return r; }
  const text = (r.payee + " " + r.payee_key).toLowerCase();
  const strong = STRONG.find(([, re]) => re.test(text));
  if (strong) { r.category = strong[0]; return r; }
  const tag = tagCategory(r._tag ?? r.raw?.Tags);
  if (tag) { r.type = tag.type; r.category = tag.category; return r; }
  if (tag === false) return r;                       // a "people" tag (Money Transfer …): you decide, no guessing
  const hit = KEYWORDS.find(([, re]) => re.test(text));
  if (hit) r.category = hit[0];
  return r;
}

// Paytm tags ("#🥘 Food", "#🧾 Bill Payments" …) → our categories.
// Tags about people or unclear ones ("Money Received", "Money Transfer", "Miscellaneous", "Services") are NOT mapped:
// you decide those on Review.
const ASK_TAGS = /money|transfer|received|miscellaneous|services|personal|other/;
const TAG_MAP = [
  [/food|dining|restaurant/,        "expense", "Food & Dining"],
  [/grocer/,                        "expense", "Groceries"],
  [/fuel|commute|taxi|cab|auto/,    "expense", "Fuel & Commute"],
  [/travel/,                        "expense", "Travel & Trips"],
  [/bill|recharge|utilit/,          "expense", "Bills & Recharge"],
  [/subscri|ott/,                   "expense", "Subscriptions"],
  [/medic|health|pharma/,           "expense", "Health"],
  [/shopping/,                      "expense", "Shopping"],
  [/education/,                     "expense", "Education"],
  [/entertain|movie/,               "expense", "Entertainment"],
  [/rent|household|home/,           "expense", "Home & Family"],
  [/gift|donation/,                 "expense", "Gifts & Help"],
];
function tagCategory(tag) {
  const t = String(tag || "").toLowerCase().replace(/[^a-z ]/g, " ").trim();   // drop "#" and emoji
  if (!t) return null;
  if (ASK_TAGS.test(t)) return false;
  const hit = TAG_MAP.find(([re]) => re.test(t));
  return hit ? { type: hit[1], category: hit[2] } : null;
}

async function loadRules() {
  const { data, error } = await db.from("exp_rules").select("payee_key, type, category");
  if (error) { console.error("[exp] rules", error); return; }
  rules = Object.fromEntries(data.map((r) => [r.payee_key, { type: r.type, category: r.category }]));
  log("rules", Object.keys(rules).length);
}

// Save "always use this for this payee", then apply it to ALL of that payee's rows (old ones too)
async function saveRule(payeeKey, type, category) {
  const { error } = await db.from("exp_rules").upsert({ user_id: userId, payee_key: payeeKey, type, category }, { onConflict: "user_id,payee_key" });
  if (error) { console.error("[exp] save rule", error); alertNote("Saved, but couldn't save the rule: " + error.message); return; }
  rules[payeeKey] = { type, category };
  const { error: e2 } = await db.from(TABLE).update({ type, category, updated_at: new Date().toISOString() })
    .eq("payee_key", payeeKey);
  if (e2) console.error("[exp] apply rule", e2);
  log("rule saved", payeeKey, type, category);
}

async function loadReview() {
  if (reviewRows) return reviewRows;
  const { data, error } = await db.from(TABLE).select("*").eq("category", "")
    .order("txn_date", { ascending: false }).range(0, 999);
  if (error) { console.error("[exp] review", error); return []; }

  // Fill what we can before asking you: rules, keywords, Paytm tags (also fixes rows imported before these existed)
  const fill = {};                                      // "type|category" → [ids]
  for (const r of data) {
    const c = categorize({ ...r });
    if (c.category) (fill[c.type + "|" + c.category] ||= []).push(r.id);
  }
  for (const [k, ids] of Object.entries(fill)) {
    const [type, category] = k.split("|");
    const { error: e } = await db.from(TABLE).update({ type, category, updated_at: new Date().toISOString() }).in("id", ids);
    if (e) { console.error("[exp] auto-fill", e); continue; }
    log("auto-filled", ids.length, "→", type, category);
    ids.forEach((id) => (data.find((r) => r.id === id).category = category));
    Object.keys(cache).forEach((m) => delete cache[m]);  // month totals changed
  }
  reviewRows = data.filter((r) => !r.category);
  return reviewRows;
}
const keyOf = (r) => r.payee_key || r.payee || "(no name)";

async function updateReviewBadge() {
  const n = (await loadReview()).length;
  document.querySelectorAll("[data-badge]").forEach((b) => { b.textContent = n || ""; b.classList.toggle("hidden", !n); });
}

// #review — un-reviewed payments, grouped by payee, biggest first
async function renderReview() {
  const rows = await loadReview();
  if (!rows.length) { $("reviewList").innerHTML = `<p class="empty">All done. Every payment has a category.</p>`; return; }
  const groups = {};
  rows.forEach((r) => {
    const g = (groups[keyOf(r)] ||= { key: keyOf(r), payee: r.payee, out: 0, inn: 0, n: 0 });
    g.n++; r.is_refund || r.type === "income" ? (g.inn += Number(r.amount)) : (g.out += Number(r.amount));
  });
  const list = Object.values(groups).sort((a, b) => b.out + b.inn - (a.out + a.inn));
  $("reviewList").innerHTML = `<div class="card list-card">${list.map((g) => `
    <div class="row txn" data-group="${esc(g.key)}">
      <div class="who"><b>${esc(g.payee || g.key)}</b><small>${g.n} payment${g.n === 1 ? "" : "s"} · ${esc(g.key)}</small></div>
      <span class="amt ${g.out ? "" : "in"}">${g.out ? "−" + rs(g.out) : "+" + rs(g.inn)}</span></div>`).join("")}</div>`;
}

// #review/<key> — pick type + category once for all of this payee's payments
async function openGroup(key) {
  groupKey = key;
  const rows = (await loadReview()).filter((r) => keyOf(r) === key);
  if (!rows.length) { location.hash = "#review"; return; }
  const anyIn = rows.some((r) => r.is_refund);
  $("groupTitle").textContent = rows[0].payee || key;
  $("groupSub").textContent = key + (anyIn ? " · money in shows as + (money back)" : "");
  $("groupRows").innerHTML = rows.map(txnRow).join("");      // tap one to set it on its own (mixed payments to a friend)
  $("groupAlways").checked = !!rows[0].payee_key;
  $("groupAlwaysLabel").classList.toggle("hidden", !rows[0].payee_key);
  setGroupType(rows[0].type || "expense");
}
function setGroupType(type) {
  groupType = type;
  $("groupType").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.type === type));
  $("groupCategory").innerHTML = catOptions(type, "");
  $("gNewCat").classList.add("hidden");
  showCategoryHelp();
}
function showCategoryHelp() {
  $("groupHelp").textContent = CATEGORY_HELP[$("groupCategory").value] || "";
  $("gNewCat").classList.toggle("hidden", $("groupCategory").value !== NEW);
}

async function saveGroup() {
  const category = $("groupCategory").value;
  if (!category || category === NEW) { $("groupHelp").textContent = "Choose a category first."; return; }
  const rows = (await loadReview()).filter((r) => keyOf(r) === groupKey);
  $("groupSave").disabled = true;
  const { error } = await db.from(TABLE).update({ type: groupType, category, updated_at: new Date().toISOString() })
    .in("id", rows.map((r) => r.id));
  $("groupSave").disabled = false;
  if (error) { console.error("[exp] review save", error); $("groupHelp").textContent = "Couldn't save: " + error.message; return; }
  log("reviewed", groupKey, rows.length, groupType, category);
  if ($("groupAlways").checked && rows[0].payee_key) await saveRule(rows[0].payee_key, groupType, category);
  clearCache();
  location.hash = "#review";
}
// ---------- Categories list = defaults + your own ----------
const NEW = "__new";
function catsFor(type) {
  const all = [...CATEGORIES[type], ...(myCats[type] || [])];
  return all.filter((c, i) => all.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i);
}
// <option>s for a category <select>: "Choose…/Needs review", the list, an old category if not in it, "＋ New category…"
function catOptions(type, selected) {
  const cats = catsFor(type);
  if (selected && !cats.includes(selected)) cats.unshift(selected);    // keep an old category on an old entry
  return (selected ? "" : `<option value="">Choose…</option>`) +
    cats.map((c) => `<option ${c === selected ? "selected" : ""}>${esc(c)}</option>`).join("") +
    `<option value="${NEW}">＋ New category…</option>`;
}

async function loadSettings() {
  const { data, error } = await db.from("exp_settings").select("data").maybeSingle();
  if (error) { console.error("[exp] settings", error); return; }
  myCats = data?.data?.categories || {};
  log("my categories", myCats);
}

async function addCategory(type, select, box) {
  const input = box.querySelector("input");
  const name = input.value.trim().replace(/\s+/g, " ");
  if (!name) { input.focus(); return; }
  if (catsFor(type).some((c) => c.toLowerCase() === name.toLowerCase())) {
    select.innerHTML = catOptions(type, catsFor(type).find((c) => c.toLowerCase() === name.toLowerCase()));
  } else {
    const next = { ...myCats, [type]: [...(myCats[type] || []), name] };
    const { error } = await db.from("exp_settings").upsert({ user_id: userId, data: { categories: next }, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) { console.error("[exp] add category", error); input.setCustomValidity("Couldn't save: " + error.message); input.reportValidity(); return; }
    myCats = next;
    log("category added", type, name);
    select.innerHTML = catOptions(type, name);
  }
  input.value = "";
  box.classList.add("hidden");
  if (select.id === "groupCategory") showCategoryHelp();
}

function alertNote(msg) { console.warn("[exp]", msg); }

// ================= 10. Small helpers =================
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
