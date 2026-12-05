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
  income:     ["Salary", "DA difference", "Arrears", "Interest", "Other income"],
  investment: ["SIP / Mutual fund", "ETF", "Stocks", "PPF / NPS", "FD / RD"],
  transfer:   ["Own account", "Friends (lend / settle)"],
};
const CATEGORY_HELP = {
  "Subscriptions": "OTT, DTH, apps, cloud — things you can cancel",
  "Travel & Trips": "Trips. If someone pays back their share, mark that as money back here",
  "Cash spends": "Paying back cash you borrowed and already spent",
  "Insurance": "Health, car, term insurance premiums",
  "DA difference": "One-off DA hike back-pay. Kept apart from Salary so a normal month stays clear",
  "Arrears": "Back-pay for past months (pay fixation, increments). Kept apart from Salary",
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

const VIEWS = ["overview", "spending", "spdetail", "recurring", "recform", "transactions", "review", "trends", "import", "settings", "more", "form", "group"];
const MORE_VIEWS = ["trends", "import", "settings", "more", "review", "group", "recurring", "recform"]; // these light up "More" on the phone tab bar

let db = null;
let month = thisMonth();          // "2026-12" — month shown in Overview + Transactions
const cache = {};                 // "2026-12" → rows of that month (cleared after any save)
let typeFilter = "";              // Transactions filter
let scope = "all";                // search: "all" months, or only "month" on screen
let searchTimer = null;
let editing = null;               // row being edited (null = adding new)
let formType = "expense";
let userId = null;
let pending = null;               // Paytm rows waiting for "Save" on the Import screen
let rules = {};                   // payee_key → { type, category }  (your "always use this" choices)
let reviewRows = null;            // rows with no category yet (cleared after any save)
let groupKey = null;              // payee being reviewed on the #review/<key> screen
let groupType = "expense";
let spPeriod = 1;                 // Spending + Transactions (shared): 1 = month, 3 = calendar quarter, 12 = financial year (Apr–Mar)
let settings = {};                // your private settings (exp_settings.data): { categories: {…}, skipped: [ext_id…] }
let myCats = {};                  // your own categories { expense: ["Pet care"], … } = settings.categories
let recItems = null;              // recurring entries (cleared after any change)
let recEditing = null, rType = "income";
let trStart = null;               // Trends: first month of the financial year shown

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

  // Month switchers (Overview, Transactions, Spending). On Spending the arrows jump a whole quarter / year.
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-step]");
    if (!b) return;
    const byPeriod = !!b.closest("[data-period]");                      // Spending + Transactions jump a whole period
    month = byPeriod ? addMonths(periodStart(month), Number(b.dataset.step) * spPeriod) : addMonths(month, Number(b.dataset.step));
    if (month > thisMonth()) month = thisMonth();
    route();
  });

  // Transactions: type filter + search
  $("typeFilter").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    typeFilter = b.dataset.type;
    $("typeFilter").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    renderTransactions();
  });
  // Typing searches ALL months in the database (wait 300 ms after the last key, so we don't query per letter)
  $("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderTransactions, 300); });
  $("scope").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (b) setScope(b.dataset.scope);
  });
  $("list").addEventListener("click", (e) => {
    const r = e.target.closest("[data-id]"); if (r) location.hash = "#edit/" + r.dataset.id;
  });

  // Form
  $("formType").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (b) setFormType(b.dataset.type);
  });
  $("form").addEventListener("submit", saveForm);
  $("fDelete").addEventListener("click", deleteRow);

  // Any column chart: tap a column → its value shows in that chart's readout
  document.addEventListener("click", (e) => {
    const col = e.target.closest("[data-col]"); if (!col) return;
    const cc = col.closest(".cc");
    cc.querySelector(".cc-read").textContent = col.dataset.col;
    cc.querySelectorAll("[data-col]").forEach((c) => c.classList.toggle("sel", c === col));
  });

  // Overview: due recurring entries
  $("dueCard").addEventListener("click", (e) => {
    const b = e.target.closest("[data-add],[data-skip]"); if (b) dueAction(b);
  });

  // Recurring form
  $("rType").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setRType(b.dataset.type); });
  $("rCategory").addEventListener("change", () => $("rNewCat").classList.toggle("hidden", $("rCategory").value !== NEW));
  $("rNewCat").querySelector("button").addEventListener("click", () => addCategory(rType, $("rCategory"), $("rNewCat")));
  $("rForm").addEventListener("submit", saveRec);
  $("rDelete").addEventListener("click", deleteRec);
  $("recList").addEventListener("click", (e) => { const r = e.target.closest("[data-rec]"); if (r) location.hash = "#recurring/" + r.dataset.rec; });

  // Settings
  $("settingsView").addEventListener("click", settingsClick);
  $("ruleSearch").addEventListener("input", renderRules);
  $("exportCsv").addEventListener("click", exportCsv);

  // Trends: financial year arrows
  $("trBar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-trstep]"); if (!b) return;
    trStart = addMonths(trStart, 12 * Number(b.dataset.trstep));
    renderTrends();
  });

  // Period switch — one setting shared by Spending and Transactions, so drill-downs keep the same period
  document.querySelectorAll(".seg.period").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    setPeriod(Number(b.dataset.p));
    route();
  }));
  $("spDash").addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) location.hash = "#spending/" + go.dataset.go;
  });
  $("spBody").addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { location.hash = "#spending/" + go.dataset.go; return; }
    const c = e.target.closest("[data-go-cat]");
    if (c) { location.hash = "#spending/cat/" + encodeURIComponent(c.dataset.goCat); return; }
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
  $("fCategory").addEventListener("change", () => {
    $("fNewCat").classList.toggle("hidden", $("fCategory").value !== NEW);
    $("fHelp").textContent = CATEGORY_HELP[$("fCategory").value] || "";
  });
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
  const view = name === "add" || name === "edit" ? "form" : name === "review" && arg ? "group"
             : name === "spending" && arg ? "spdetail" : name === "recurring" && arg ? "recform" : VIEWS.includes(name) ? name : "overview";
  log("route", name, arg || "");

  document.querySelectorAll("section[data-view]").forEach((s) => s.classList.toggle("hidden", s.dataset.view !== view));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const n = a.dataset.nav;
    a.classList.toggle("on", n === view || (n === "spending" && view === "spdetail") || (n === "more" && MORE_VIEWS.includes(view) && a.closest("#tabs")));
  });
  window.scrollTo(0, 0);

  document.querySelectorAll("[data-month]").forEach((m) => (m.innerHTML = m.hasAttribute("data-period") ? periodBar() : monthBar()));
  if (view === "overview") await renderOverview();
  if (view === "transactions") await renderTransactions();
  if (view === "spending") await renderSpending();
  if (view === "trends") await renderTrends();
  if (view === "settings") await renderSettings();
  if (view === "recurring") await renderRecurring();
  if (view === "recform") await openRecForm(arg);
  if (view === "spdetail") await renderSpDetail(decodeURIComponent(location.hash.slice(1).split("/").slice(1).join("/")));
  if (view === "form") await openForm(name, arg);
  if (view === "review") await renderReview();
  if (view === "group") await openGroup(decodeURIComponent(arg));
  updateReviewBadge();
}

function setPeriod(p) {
  spPeriod = p;
  document.querySelectorAll(".seg.period button").forEach((x) => x.classList.toggle("on", Number(x.dataset.p) === p));
  $("scopeHere").textContent = "This " + ({ 1: "month", 3: "quarter", 12: "year" })[p];
}
function periodBar() {
  return `<button data-step="-1" aria-label="Previous">‹</button><b>${periodLabel()}</b>
          <button data-step="1" aria-label="Next" ${addMonths(periodStart(month), spPeriod) > thisMonth() ? "disabled" : ""}>›</button>`;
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
  await renderDue();
  const todo = (await loadReview()).length;
  $("reviewCard").classList.toggle("hidden", !todo);
  $("reviewCard").querySelector("span").textContent = `${todo} payment${todo === 1 ? "" : "s"} need a category`;
}
const tile = (k, v) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div></div>`;

// ================= 5b. Spending: where does the money go? =================
// Only expenses count. Money back (refunds, a cousin's share) is subtracted from the same category/payee.
// Dashboard answers 4 questions on one screen; tiles open the detail lists:
//   Category  — which kind of spending is biggest?
//   Payee     — who gets most of my money?
//   Leaks     — small payments I don't notice, but that add up (≥ 4 times, ≤ ₹300 each)
//   Rising    — what is growing vs my usual (avg of the 3 months before)?
//   Repeats   — what charges me every month (subscriptions, bills)? Looks back 6 months.
const LEAK_MIN_COUNT = 4, LEAK_MAX_AVG = 300, RISE_MIN = 300, REPEAT_MIN_MONTHS = 3;

// ---------- Dashboard: fits one phone screen ----------
//   1. How much? big number + vs usual     2. Where? top 5 categories + Other
//   3. When? columns (days, or months)      4. Act on? 4 tiles → detail lists
// Fixed calendar periods: Month · Quarter (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec) · Financial year (Apr–Mar)
function periodStart(m) {
  const [y, mo] = m.split("-").map(Number);
  if (spPeriod === 3) return `${y}-${String(Math.floor((mo - 1) / 3) * 3 + 1).padStart(2, "0")}`;
  if (spPeriod === 12) return mo >= 4 ? `${y}-04` : `${y - 1}-04`;
  return m;
}
function periodMonths() { const s = periodStart(month); return Array.from({ length: spPeriod }, (_, i) => addMonths(s, i)); }
// The month the tiles talk about: last month of the period, or this month if the period isn't over
function refMonth() { const ms = periodMonths(), last = ms[ms.length - 1]; return last > thisMonth() ? thisMonth() : last; }
function periodLabel() {
  const ms = periodMonths(), y = Number(ms[0].slice(0, 4));
  if (spPeriod === 3) return `${shortMonth(ms[0])} – ${shortMonth(ms[2])} ${y}`;
  if (spPeriod === 12) return `FY ${y}–${String(y + 1).slice(2)}`;
  return monthName(month);
}
const isSpend = (r) => r.type === "expense";

async function renderSpending() {
  const bar = document.querySelector("section[data-view=spending] [data-month]");
  bar.querySelector("b").textContent = periodLabel();
  bar.querySelector("[data-step='1']").disabled = addMonths(periodStart(month), spPeriod) > thisMonth();
  const ms = periodMonths(), rm = refMonth();
  const before = [1, 2, 3].map((n) => addMonths(ms[0], -n));             // for "vs usual"
  let data;
  try { data = await Promise.all([...ms, ...before].map(loadMonth)); }
  catch (e) { $("spDash").innerHTML = `<p class="note">Couldn't load: ${esc(e.message)}</p>`; return; }
  const inPeriod = data.slice(0, ms.length).map((rows) => rows.filter(isSpend));
  const prev = data.slice(ms.length).map((rows) => rows.filter(isSpend)).filter((r) => r.length);
  const rows = inPeriod.flat();
  if (!rows.length) { $("spDash").innerHTML = `<p class="empty">No spending in ${periodLabel()}.</p>`; return; }
  // "Spent" = sum of categories where you paid more than you got back. A category with MORE money back than
  // spending (e.g. a big credit marked as refund) isn't spending — show it separately so you can check it.
  const allCats = groupBy(rows, (r) => r.category || "Needs review");
  const total = allCats.filter((g) => g.total > 0).reduce((a, g) => a + g.total, 0);
  const backCats = allCats.filter((g) => g.total < 0);
  const back = -backCats.reduce((a, g) => a + g.total, 0);

  // 1. How much — vs usual (month: same days of the 3 months before; period: avg per month)
  let compare = "";
  if (spPeriod === 1 && prev.length) {
    const upTo = month === thisMonth() ? today().slice(8, 10) : "31";
    const usual = prev.reduce((a, p) => a + sumNet(p.filter((r) => r.txn_date.slice(8, 10) <= upTo)), 0) / prev.length;
    const d = total - usual, p = usual > 0 ? Math.round((d / usual) * 100) : 0;
    compare = Math.abs(p) < 5 ? `about your usual` :
      `<span class="trend ${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"} ${Math.abs(p)}%</span> vs usual ${rs(Math.round(usual))}`;
  } else if (spPeriod > 1) {
    // Unfinished period: average only over months that have happened, or it looks cheaper than it is
    const done = ms.filter((m) => m <= thisMonth()).length;
    compare = `avg ${rs(Math.round(total / done))} / month` + (done < ms.length ? ` · ${done} of ${ms.length} months so far` : "");
  }

  // 2. Where — top 5 + Other
  const cats = allCats.filter((g) => g.total > 0);
  const top = cats.slice(0, 5), rest = cats.slice(5);
  if (rest.length) top.push({ key: "Other", total: rest.reduce((a, g) => a + g.total, 0), other: rest.length });
  const max = Math.max(...top.map((g) => g.total));

  // 3. When — one column per day (month) or per month (period)
  let cols;
  if (spPeriod === 1) {
    const [y, m] = month.split("-").map(Number), days = new Date(y, m, 0).getDate();
    cols = Array.from({ length: days }, (_, i) => {
      const d = String(i + 1).padStart(2, "0");
      return { label: String(i + 1), tip: `${dayName(month + "-" + d)}`, v: sumNet(rows.filter((r) => r.txn_date.slice(8, 10) === d)), tick: [1, 8, 15, 22, 29].includes(i + 1) };
    });
  } else {
    cols = ms.map((mm, i) => ({ label: shortMonth(mm).slice(0, 3), tip: monthName(mm), v: sumNet(inPeriod[i]), tick: true }));
  }

  // 4. Act on — computed for the last month of the period (or this month, if the period isn't over)
  const lastRows = inPeriod[ms.indexOf(rm)] || [];
  const payees = groupBy(rows, payeeOf).filter((g) => g.total > 0);
  const leaks = findLeaks(lastRows), leakSum = leaks.reduce((a, g) => a + g.total, 0);
  const six = await Promise.all([0, -1, -2, -3, -4, -5].map((n) => loadMonth(addMonths(rm, n)).then((r) => r.filter(isSpend))));
  const repeats = findRepeats(six), repSum = repeats.reduce((a, g) => a + g.typical, 0);
  const risingTop = ((await findRising(lastRows, rm)) || [])[0];

  $("spDash").innerHTML = `
    <div class="hero"><div class="hero-v">${rs(Math.round(total))}</div><div class="hero-k">${compare}</div>
      ${back >= 1 ? `<a class="hero-back" data-go="cat/${encodeURIComponent(backCats[backCats.length - 1].key)}">+${rs(Math.round(back))} came back in ${esc(backCats.map((g) => g.key).join(", "))} — more than was spent there. Check it ›</a>` : ""}</div>

    <div class="sp-grid"><div>
    <p class="label">Where it went</p>
    <div class="card cbars">${top.map((g) => `
      <div class="cbar" data-go="${g.other ? "all" : "cat/" + encodeURIComponent(g.key)}" role="button" tabindex="0">
        <span class="cn">${esc(g.key)}${g.other ? ` <small>${g.other}</small>` : ""}</span>
        <span class="ct"><i style="width:${Math.max(2, (g.total / max) * 100)}%"></i></span>
        <span class="cv">${rsShort(g.total)}<small>${pct(g.total, total)}%</small></span>
      </div>`).join("")}</div>

    </div><div>
    <p class="label">When</p>
    <div class="card">${columns(cols)}</div>

    <div class="tiles act">
      ${actTile("payee", "Top payee", payees[0] ? esc(payees[0].key) : "–", payees[0] ? rs(Math.round(payees[0].total)) : "")}
      ${actTile("leaks", "Small &amp; frequent", leaks.length ? rs(Math.round(leakSum)) : "None", leaks.length ? `${leaks.length} payee${leaks.length === 1 ? "" : "s"} · ${shortMonth(rm)}` : shortMonth(rm))}
      ${actTile("repeats", "Repeats monthly", repeats.length ? rs(Math.round(repSum)) : "None", repeats.length ? `${rs(Math.round(repSum * 12))} a year` : "")}
      ${actTile("rising", "Higher than usual", risingTop && risingTop.diff > 0 ? esc(risingTop.c) : "Nothing", risingTop && risingTop.diff > 0 ? `▲ ${rs(Math.round(risingTop.diff))} · ${shortMonth(rm)}` : shortMonth(rm))}
    </div>
    </div></div>`;
}
const actTile = (go, k, v, sub) => `<div class="tile act-tile" data-go="${go}" role="button" tabindex="0">
  <div class="k">${k} <span class="chev">›</span></div><div class="v sm">${v}</div><div class="k">${sub}</div></div>`;

// Column chart — plain HTML, FIXED height and text size at every screen width (only bar widths change).
// One series, one color; tap a column → readout above shows its value.
// opt: { h: plot height px, fmt: value → text }. c.text overrides the readout text for one column.
function columns(cols, opt = {}) {
  const fmt = opt.fmt || ((v) => rs(Math.round(v)));
  const max = Math.max(...cols.map((c) => c.v), 1);
  const dense = cols.length > 15;
  return `<div class="cc ${dense ? "dense" : ""}" role="img" aria-label="${esc(opt.label || "Over time")}">
    <div class="cc-head"><span class="cc-max">${cols.some((c) => c.v > 0) ? (opt.short || rsShort)(max) : "Nothing entered"}</span><span class="cc-read">Tap a bar</span></div>
    <div class="cc-plot" style="height:${opt.h || 160}px">${cols.map((c) => { const t = esc(`${c.tip}: ${c.text ?? fmt(c.v)}`); return `
      <button class="cc-col" data-col="${t}" aria-label="${t}">
        <i style="height:${c.v > 0 ? Math.max(2, (c.v / max) * 100) : 0}%"></i></button>`; }).join("")}</div>
    <div class="cc-axis">${cols.map((c) => `<span>${c.tick ? esc(c.label) : ""}</span>`).join("")}</div>
  </div>`;
}

// ---------- Detail lists (behind the tiles / bars) ----------
async function renderSpDetail(what) {
  $("spBody").innerHTML = "";
  const ms = periodMonths();
  const inPeriod = (await Promise.all(ms.map(loadMonth))).map((r) => r.filter(isSpend));
  const rm = refMonth(), rows = inPeriod.flat(), total = sumNet(rows), last = inPeriod[ms.indexOf(rm)] || [];
  const sub = (t) => ($("spdSub").textContent = t);

  if (what.startsWith("cat/")) {
    const cat = what.slice(4);
    const inCat = rows.filter((r) => (r.category || "Needs review") === cat);
    $("spdTitle").textContent = cat;
    sub(`${rs(Math.round(sumNet(inCat)))} in ${periodLabel()} · who got it`);
    listBars(groupBy(inCat, payeeOf).filter((g) => g.total > 0), (g) => `${g.n}×`);
    $("spBody").insertAdjacentHTML("beforeend", `<a class="btn" style="width:100%" data-search="${esc(cat === "Needs review" ? "" : cat)}">See each payment</a>`);
  } else if (what === "all") {
    const pos = groupBy(rows, (r) => r.category || "Needs review").filter((g) => g.total > 0);
    const spent = pos.reduce((a, g) => a + g.total, 0);
    $("spdTitle").textContent = "All categories";
    sub(`${rs(Math.round(spent))} spent in ${periodLabel()}`);
    listBars(pos, (g) => pct(g.total, spent) + "%", (g) => "cat/" + encodeURIComponent(g.key));
  } else if (what === "payee") {
    $("spdTitle").textContent = "Payees";
    sub(`Top 25 in ${periodLabel()}`);
    listBars(groupBy(rows, payeeOf).filter((g) => g.total > 0).slice(0, 25), (g) => `${g.n}× · ${pct(g.total, total)}%`);
  } else if (what === "leaks") {
    const leaks = findLeaks(last), sum = leaks.reduce((a, g) => a + g.total, 0);
    $("spdTitle").textContent = "Small & frequent";
    sub(`${monthName(rm)}: payments of ₹${LEAK_MAX_AVG} or less, ${LEAK_MIN_COUNT}+ times. ${rs(Math.round(sum))} this month ≈ ${rs(Math.round(sum * 12))} a year. Not all are bad — the question is which you'd cut.`);
    leaks.length ? listBars(leaks, (g) => `${g.n} × ~${rs(Math.round(g.total / g.n))}`) : ($("spBody").innerHTML = `<p class="empty">None this month.</p>`);
  } else if (what === "rising") {
    const list = await findRising(last, rm);
    $("spdTitle").textContent = "vs usual";
    sub(`${monthName(rm)} vs the average of the 3 months before${rm === thisMonth() ? ` (day 1–${Number(today().slice(8, 10))} of each, since this month isn't over)` : ""}.`);
    if (list === null) { $("spBody").innerHTML = `<p class="empty">Needs at least 2 earlier months. Import older Paytm files.</p>`; return; }
    if (!list.length) { $("spBody").innerHTML = `<p class="empty">Nothing unusual — every category within ₹${RISE_MIN} of usual.</p>`; return; }
    $("spBody").innerHTML = `<div class="card list-card">${list.map((x) => {
      const up = x.diff > 0, p = x.usual > 0 ? Math.round((x.diff / x.usual) * 100) : null;
      return `<div class="row txn" data-go-cat="${esc(x.c)}">
        <div class="who"><b>${esc(x.c)}</b><small>${rs(Math.round(x.now))} now · usual ${rs(Math.round(x.usual))}</small></div>
        <span class="trend ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${rs(Math.abs(Math.round(x.diff)))}${p != null ? ` <small>${up ? "+" : ""}${p}%</small>` : ""}</span></div>`;
    }).join("")}</div>`;
  } else if (what === "repeats") {
    const six = await Promise.all([0, -1, -2, -3, -4, -5].map((n) => loadMonth(addMonths(rm, n)).then((r) => r.filter(isSpend))));
    const list = findRepeats(six), sum = list.reduce((a, g) => a + g.typical, 0);
    $("spdTitle").textContent = "Repeats monthly";
    sub(`Same payee, similar amount, in 3+ of the last 6 months, plus Subscriptions. ${rs(Math.round(sum))}/month = ${rs(Math.round(sum * 12))}/year. Each is a fixed cost — check you still need it.`);
    list.length ? listBars(list.map((g) => ({ ...g, total: g.typical })), (g) => `/mo · ${g.seen} of 6 mo`) : ($("spBody").innerHTML = `<p class="empty">No repeating charges found.</p>`);
  }
}

// Compact list: one line per item (name · bar · value), tap → transactions (or a deeper list)
function listBars(groups, right, goFn) {
  const max = Math.max(...groups.map((g) => g.total), 1);
  $("spBody").innerHTML = `<div class="card cbars">${groups.map((g) => `
    <div class="cbar" ${goFn ? `data-go="${goFn(g)}"` : `data-search="${esc(g.key)}"`} role="button" tabindex="0">
      <span class="cn">${esc(g.key)}</span>
      <span class="ct"><i style="width:${Math.max(2, (g.total / max) * 100)}%"></i></span>
      <span class="cv">${rsShort(g.total)}<small>${right(g)}</small></span>
    </div>`).join("")}</div>`;
}

// ---------- The analyses (pure functions: rows in → list out) ----------
function findLeaks(rows) {
  return groupBy(rows, payeeOf).filter((g) => g.n >= LEAK_MIN_COUNT && g.total / g.n <= LEAK_MAX_AVG && g.total > 0);
}
function findRepeats(monthsRows) {
  const all = monthsRows.flat().filter((r) => !r.is_refund);
  return groupBy(all, payeeOf).map((g) => {
    const seen = new Set(g.rows.map((r) => r.txn_date.slice(0, 7)));
    const amts = g.rows.map((r) => Number(r.amount)).sort((a, b) => a - b);
    const typical = amts[Math.floor(amts.length / 2)];
    const steady = amts[amts.length - 1] <= amts[0] * 1.35 || g.rows[0].category === "Subscriptions";
    return { ...g, seen: seen.size, typical, steady, perMonth: g.n / seen.size, cat: g.rows[0].category };
  }).filter((g) => (g.seen >= REPEAT_MIN_MONTHS && g.steady && g.perMonth <= 1.5) || (g.cat === "Subscriptions" && g.seen >= 1))
    .sort((a, b) => b.typical - a.typical);
}
// Compare like with like: day 1–N of this month vs day 1–N of each earlier month. null = not enough history.
async function findRising(cur, ref) {
  const earlierMonths = [1, 2, 3].map((n) => addMonths(ref, -n));
  const earlier = (await Promise.all(earlierMonths.map(loadMonth))).map((r) => r.filter(isSpend)).filter((r) => r.length);
  if (earlier.length < 2) return null;
  const upTo = ref === thisMonth() ? today().slice(8, 10) : "31";
  const same = earlier.map((rows) => rows.filter((r) => r.txn_date.slice(8, 10) <= upTo));
  const key = (r) => r.category || "Needs review";
  const cats = new Set([...cur, ...same.flat()].map(key));
  return [...cats].map((c) => {
    const now = sumNet(cur.filter((r) => key(r) === c));
    const usual = same.reduce((a, rows) => a + sumNet(rows.filter((r) => key(r) === c)), 0) / same.length;
    return { c, now, usual, diff: now - usual };
  }).filter((x) => Math.abs(x.diff) >= RISE_MIN).sort((a, b) => b.diff - a.diff);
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

// Jump to Transactions with a search filled in
function showTransactions(q) {
  $("search").value = q || "";
  scope = "month";                                          // came from Spending → stay in the same period
  $("scope").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.scope === scope));
  typeFilter = "";
  $("typeFilter").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.type === ""));
  location.hash = "#transactions";
}

// ================= 6. Transactions list =================
// Two jobs: empty search = browse one month; typed search = find across ALL months (or just this one)
async function renderTransactions() {
  const q = $("search").value.trim();
  const searching = q.length > 0;
  const everywhere = searching && scope === "all";
  $("scope").classList.toggle("hidden", !searching);
  $("txMonth").classList.toggle("hidden", everywhere);
  $("searchSum").classList.add("hidden");

  let rows;
  try {
    rows = everywhere ? await searchAll(q)
      : (await Promise.all(periodMonths().map(loadMonth))).reverse().flat();   // newest month first
  }
  catch (e) { $("list").innerHTML = `<p class="note">Couldn't load: ${esc(e.message)}</p>`; return; }

  const ql = q.toLowerCase();
  const shown = rows.filter((r) => (!typeFilter || r.type === typeFilter) &&
    (!searching || matches(r, ql)));

  // Summary of what's shown (period, filter and search all applied)
  const spent = shown.filter((r) => r.type === "expense").reduce((a, r) => a + net(r), 0);
  const income = shown.filter((r) => r.type === "income").reduce((a, r) => a + Number(r.amount), 0);
  const invested = shown.filter((r) => r.type === "investment").reduce((a, r) => a + Number(r.amount), 0);
  $("txSum").textContent = everywhere || !shown.length ? "" : [`${shown.length} entr${shown.length === 1 ? "y" : "ies"}`,
    spent ? `${rs(Math.round(spent))} spent` : "", income ? `${rs(Math.round(income))} income` : "", invested ? `${rs(Math.round(invested))} invested` : ""]
    .filter(Boolean).join(" · ");

  if (!shown.length) {
    $("list").innerHTML = `<p class="empty">${searching ? `Nothing matches “${esc(q)}”${everywhere ? " in any month" : ` in ${periodLabel()}`}.` : `No entries in ${periodLabel()}.`}</p>`;
    return;
  }
  if (searching) {
    const out = shown.filter((r) => r.type === "expense").reduce((a, r) => a + net(r), 0);
    const dates = shown.map((r) => r.txn_date).sort();
    const span = dates[0].slice(0, 7) === dates[dates.length - 1].slice(0, 7) ? monthName(dates[0].slice(0, 7))
      : `${shortMonth(dates[0].slice(0, 7))} ${dates[0].slice(2, 4)} – ${shortMonth(dates[dates.length - 1].slice(0, 7))} ${dates[dates.length - 1].slice(2, 4)}`;
    $("searchSum").textContent = `${shown.length}${shown.length >= SEARCH_LIMIT ? "+" : ""} payment${shown.length === 1 ? "" : "s"} · ${rs(Math.round(out))} spent · ${span}`;
    $("searchSum").classList.remove("hidden");
  }

  // Group by date: one inset card per day (year shown when results span months)
  const byDay = {};
  shown.forEach((r) => (byDay[r.txn_date] ||= []).push(r));
  $("list").innerHTML = Object.entries(byDay).map(([d, list]) => `
    <p class="label day">${dayName(d, everywhere || spPeriod === 12)}</p>
    <div class="card list-card">${list.map(txnRow).join("")}</div>`).join("");
}

// Same test in the database and in the browser: words in payee / category / note / account / UPI id, or the exact amount
function matches(r, ql) {
  if (/^\d+(\.\d+)?$/.test(ql) && Number(r.amount) === Number(ql)) return true;
  return [r.payee, r.category, r.note, r.account, r.payee_key].join(" ").toLowerCase().includes(ql);
}

const SEARCH_LIMIT = 500;
const searchCache = {};
async function searchAll(q) {
  const key = q.toLowerCase();
  if (searchCache[key]) return searchCache[key];
  const safe = q.replace(/[,()%*\\]/g, " ").trim();            // characters that would break the filter syntax
  const like = `%${safe}%`;
  const ors = ["payee", "category", "note", "account", "payee_key"].map((c) => `${c}.ilike.${like}`);
  if (/^\d+(\.\d+)?$/.test(safe)) ors.push(`amount.eq.${safe}`);
  const { data, error } = await db.from(TABLE).select("*").or(ors.join(","))
    .order("txn_date", { ascending: false }).order("txn_time", { ascending: false, nullsFirst: false })
    .limit(SEARCH_LIMIT);
  if (error) { console.error("[exp] search", error); throw error; }
  log("search all", q, data.length, "rows");
  searchCache[key] = data;
  return data;
}

function setScope(sc) {
  scope = sc;
  $("scope").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.scope === sc));
  renderTransactions();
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
  $("fHelp").textContent = CATEGORY_HELP[$("fCategory").value] || "";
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
function clearCache() { recItems = null; Object.keys(cache).forEach((k) => delete cache[k]); Object.keys(searchCache).forEach((k) => delete searchCache[k]); reviewRows = null; }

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
  settings = data?.data || {};
  myCats = settings.categories || {};
  log("settings", settings);
}
// Merge a change into your settings and save the whole object (one row per user)
async function saveSettings(patch) {
  const next = { ...settings, ...patch };
  const { error } = await db.from("exp_settings").upsert({ user_id: userId, data: next, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) { console.error("[exp] save settings", error); return error; }
  settings = next;
  myCats = settings.categories || {};
  return null;
}

async function addCategory(type, select, box) {
  const input = box.querySelector("input");
  const name = input.value.trim().replace(/\s+/g, " ");
  if (!name) { input.focus(); return; }
  if (catsFor(type).some((c) => c.toLowerCase() === name.toLowerCase())) {
    select.innerHTML = catOptions(type, catsFor(type).find((c) => c.toLowerCase() === name.toLowerCase()));
  } else {
    const next = { ...myCats, [type]: [...(myCats[type] || []), name] };
    const error = await saveSettings({ categories: next });
    if (error) { console.error("[exp] add category", error); input.setCustomValidity("Couldn't save: " + error.message); input.reportValidity(); return; }
    log("category added", type, name);
    select.innerHTML = catOptions(type, name);
  }
  input.value = "";
  box.classList.add("hidden");
  if (select.id === "groupCategory") showCategoryHelp();
}

function alertNote(msg) { console.warn("[exp]", msg); }

// ================= 11. Recurring entries (salary, SIPs …) =================
// Each item makes one entry per month: ext_id "rec-<item id>-<YYYY-MM>". The database refuses a second copy,
// so "Add" can never double-count. Skipped months are remembered in your settings.
async function loadRecurring() {
  if (recItems) return recItems;
  const { data, error } = await db.from("exp_recurring").select("*").order("created_at");
  if (error) { console.error("[exp] recurring", error); return []; }
  recItems = data;
  return data;
}
const recStart = (it) => it.start_month || (it.created_at || today()).slice(0, 7);
function monthsBetween(a, b) { const out = []; for (let m = a; m <= b; m = addMonths(m, 1)) out.push(m); return out; }
function recDate(it, m) {
  const [y, mo] = m.split("-").map(Number);
  return `${m}-${String(Math.min(it.day || 1, new Date(y, mo, 0).getDate())).padStart(2, "0")}`;
}
const recId = (it, m) => `rec-${it.id}-${m}`;

// What's due: every active item, every month from its start to now (this month only once its day has come)
async function findDue() {
  const items = (await loadRecurring()).filter((i) => i.active);
  if (!items.length) return [];
  const cur = thisMonth(), day = Number(today().slice(8, 10));
  const from = items.map(recStart).sort()[0];
  const { data, error } = await db.from(TABLE).select("ext_id").eq("source", "recurring").gte("txn_date", from + "-01").range(0, 4999);
  if (error) { console.error("[exp] due", error); return []; }
  const done = new Set([...data.map((r) => r.ext_id), ...(settings.skipped || [])]);
  return items.map((it) => ({ it, months: monthsBetween(recStart(it), cur)
    .filter((m) => (m < cur || day >= (it.day || 1)) && !done.has(recId(it, m))) }))
    .filter((x) => x.months.length);
}

async function renderDue() {
  const items = await loadRecurring();
  if (!items.length) {
    $("dueCard").innerHTML = `<a class="card review-card" href="#recurring"><span>Salary &amp; SIPs aren't on Paytm — set them up once</span><span class="chev">›</span></a>`;
    return;
  }
  const due = await findDue();
  $("dueCard").innerHTML = due.length ? `<p class="label">Due — confirm the amount</p><div class="card list-card due">${due.map(({ it, months }) => {
    const n = months.length, label = n === 1 ? monthName(months[0])
      : `${n} months · ${shortMonth(months[0])} ${months[0].slice(2, 4)} – ${shortMonth(months[n - 1])} ${months[n - 1].slice(2, 4)}`;
    return `<div class="row due-row" data-rec="${it.id}">
      <div class="who"><b>${esc(it.name)}</b><small>${esc(label)} · ${esc(it.category)}</small></div>
      <input class="input due-amt" type="number" inputmode="decimal" min="0.01" step="0.01" value="${Number(it.amount)}" aria-label="Amount for ${esc(it.name)}">
      <button class="btn btn-primary due-btn" data-add>Add${n > 1 ? " " + n : ""}</button>
      <button class="btn due-btn" data-skip>Skip</button></div>`;
  }).join("")}</div>` : "";
}

async function dueAction(btn) {
  const row = btn.closest("[data-rec]"), it = recItems.find((i) => i.id === row.dataset.rec);
  const months = (await findDue()).find((x) => x.it.id === it.id)?.months || [];
  if (!months.length) return route();
  btn.disabled = true;
  if (btn.hasAttribute("data-skip")) {
    const err = await saveSettings({ skipped: [...(settings.skipped || []), ...months.map((m) => recId(it, m))] });
    if (err) { btn.disabled = false; return; }
    log("skipped", it.name, months);
  } else {
    const amount = Math.round(Number(row.querySelector(".due-amt").value) * 100) / 100;
    if (!(amount > 0)) { btn.disabled = false; row.querySelector(".due-amt").focus(); return; }
    const rows = months.map((m) => ({ user_id: userId, txn_date: recDate(it, m), type: it.type, amount, category: it.category,
      payee: it.name, payee_key: "", account: it.account || "", note: "", source: "recurring", ext_id: recId(it, m) }));
    const { error } = await db.from(TABLE).upsert(rows, { onConflict: "user_id,ext_id", ignoreDuplicates: true });
    if (error) { console.error("[exp] add due", error); btn.disabled = false; return; }
    log("added recurring", it.name, months.length, "×", amount);
  }
  clearCache();
  route();
}

async function renderRecurring() {
  const items = await loadRecurring();
  $("recList").innerHTML = items.length ? `<div class="card list-card">${items.map((it) => `
    <div class="row txn" data-rec="${it.id}">
      <div class="who"><b>${esc(it.name)}${it.active ? "" : " <small class='muted'>· paused</small>"}</b>
        <small>${esc(it.category)} · day ${it.day} · from ${monthName(recStart(it))}</small></div>
      <span class="amt ${it.type === "income" ? "in" : ""}">${it.type === "income" ? "+" : ""}${rs(it.amount)}</span></div>`).join("")}</div>`
    : `<p class="empty">Nothing yet. Add your salary first — then SIPs.</p>`;
}

function setRType(type, keep) {
  rType = type;
  $("rType").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.type === type));
  $("rCategory").innerHTML = catOptions(type, keep ?? (type === "income" ? "Salary" : ""));
  $("rNewCat").classList.add("hidden");
}

async function openRecForm(arg) {
  $("rErr").classList.add("hidden");
  $("rDelete").dataset.armed = ""; $("rDelete").textContent = "Delete";
  recEditing = arg === "new" ? null : (await loadRecurring()).find((i) => i.id === arg) || null;
  $("rTitle").textContent = recEditing ? "Edit" : "New recurring";
  $("rDelete").classList.toggle("hidden", !recEditing);
  const it = recEditing || { name: "", type: "income", amount: "", category: "Salary", day: 1, start_month: thisMonth(), account: "", active: true };
  setRType(it.type, it.category);
  $("rName").value = it.name; $("rAmount").value = it.amount; $("rDay").value = it.day;
  $("rStart").value = recStart(it); $("rAccount").value = it.account || ""; $("rActive").checked = it.active;
}

async function saveRec(e) {
  e.preventDefault();
  const err = (m) => { $("rErr").textContent = m; $("rErr").classList.remove("hidden"); };
  if ($("rCategory").value === NEW || !$("rCategory").value) return err("Choose a category.");
  const row = { name: $("rName").value.trim(), type: rType, amount: Math.round(Number($("rAmount").value) * 100) / 100,
    category: $("rCategory").value, day: Math.min(28, Math.max(1, Number($("rDay").value) || 1)),
    start_month: $("rStart").value || thisMonth(), account: $("rAccount").value.trim(), active: $("rActive").checked };
  if (!row.name) return err("Give it a name.");
  if (!(row.amount > 0)) return err("Enter an amount above 0.");
  $("rSave").disabled = true;
  const res = recEditing ? await db.from("exp_recurring").update(row).eq("id", recEditing.id)
                         : await db.from("exp_recurring").insert({ ...row, user_id: userId });
  $("rSave").disabled = false;
  if (res.error) {
    console.error("[exp] save recurring", res.error);
    return err(/start_month/.test(res.error.message) ? "One-time setup missing: run supabase-2-recurring.sql in Supabase (see README)." : "Couldn't save: " + res.error.message);
  }
  log(recEditing ? "recurring updated" : "recurring added", row);
  recItems = null;
  location.hash = "#overview";                     // Overview now shows what's due (incl. past months)
}

async function deleteRec() {
  const b = $("rDelete");
  if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Tap again — entries already added stay"; return; }
  const { error } = await db.from("exp_recurring").delete().eq("id", recEditing.id);
  if (error) { console.error("[exp] delete recurring", error); return; }
  recItems = null;
  location.hash = "#recurring";
}

// ================= 12. Trends: am I doing better over time? =================
// One financial year (Apr–Mar). 4 small charts, same 12 months, ONE measure each (no shared scale, no legend).
const fyOf = (m) => { const [y, mo] = m.split("-").map(Number); return mo >= 4 ? `${y}-04` : `${y - 1}-04`; };

async function renderTrends() {
  trStart ||= fyOf(thisMonth());
  const ms = monthsBetween(trStart, addMonths(trStart, 11)), y = Number(trStart.slice(0, 4));
  $("trBar").innerHTML = `<button data-trstep="-1" aria-label="Previous year">‹</button><b>FY ${y}–${String(y + 1).slice(2)}</b>
    <button data-trstep="1" aria-label="Next year" ${addMonths(trStart, 12) > thisMonth() ? "disabled" : ""}>›</button>`;
  let data;
  try { data = await Promise.all(ms.map(loadMonth)); }
  catch (e) { $("trDash").innerHTML = `<p class="note">Couldn't load: ${esc(e.message)}</p>`; return; }
  const per = data.map(totals);
  const sum = (k) => per.reduce((a, t) => a + t[k], 0);
  const inc = sum("income"), exp = sum("expense"), inv = sum("investment");
  const rate = inc > 0 ? Math.round(((inc - exp) / inc) * 100) : null;
  const done = ms.filter((m) => m <= thisMonth()).length;
  const lbl = (m) => shortMonth(m).slice(0, 3);
  const col = (k) => ms.map((m, i) => ({ label: lbl(m), tip: monthName(m), v: Math.max(0, per[i][k]), tick: true }));
  const rateCols = ms.map((m, i) => ({ label: lbl(m), tip: monthName(m), v: Math.max(0, per[i].rate ?? 0), tick: true,
    text: per[i].rate == null ? "no income entered" : Math.round(per[i].rate) + "%" }));

  $("trDash").innerHTML = `
    <div class="tiles tr-tiles">
      ${tile("Income", rsShort(inc))}${tile("Spent", rsShort(exp))}${tile("Invested", rsShort(inv))}
      ${tile("Savings rate", rate == null ? "–" : rate + "%")}
    </div>
    <p class="sub">${done < 12 ? `${done} of 12 months so far. ` : ""}Savings rate = (income − spent) ÷ income.
      ${inc === 0 ? `<a href="#recurring">No income entered — add your salary in Recurring</a> to see it.` : ""}</p>
    <div class="tr-grid">
      <div><p class="label">Income</p><div class="card">${columns(col("income"), { h: 110, label: "Income by month" })}</div></div>
      <div><p class="label">Spent</p><div class="card">${columns(col("expense"), { h: 110, label: "Spending by month" })}</div></div>
      <div><p class="label">Invested</p><div class="card">${columns(col("investment"), { h: 110, label: "Investments by month" })}</div></div>
      <div><p class="label">Savings rate</p><div class="card">${columns(rateCols, { h: 110, label: "Savings rate by month", short: (v) => Math.round(v) + "%" })}</div></div>
    </div>`;
}

// ================= 13. Settings =================
let allRules = [];

async function renderSettings() {
  // My categories (only yours; built-in ones live in the code)
  const mine = Object.entries(myCats).flatMap(([type, list]) => (list || []).map((name) => ({ type, name })));
  $("setCats").innerHTML = mine.length ? `<div class="card list-card">${mine.map((c) => `
    <div class="set-item" data-cat="${esc(c.name)}" data-type="${c.type}">
      <div class="row link txn" data-open><div class="who"><b>${esc(c.name)}</b><small>${c.type}</small></div><span class="chev">›</span></div>
      <div class="set-edit hidden">
        <div class="newcat"><input class="input" value="${esc(c.name)}" maxlength="40" aria-label="New name"><button class="btn" data-rename>Rename</button></div>
        <div class="newcat"><select class="input" aria-label="Move payments to">${catsFor(c.type).filter((x) => x !== c.name).map((x) => `<option>${esc(x)}</option>`).join("")}</select>
          <button class="btn danger" data-delcat>Delete</button></div>
        <p class="muted help">Delete moves its payments, rules and recurring entries to the category you pick.</p>
      </div></div>`).join("")}</div>`
    : `<p class="empty">None yet. Make one with "＋ New category…" in any category list.</p>`;

  // Rules
  const { data, error } = await db.from("exp_rules").select("*").order("created_at", { ascending: false });
  if (error) console.error("[exp] rules list", error);
  allRules = data || [];
  if (allRules.length) {   // show a readable name next to each UPI id
    const { data: names } = await db.from(TABLE).select("payee, payee_key").in("payee_key", allRules.map((r) => r.payee_key)).limit(2000);
    const map = Object.fromEntries((names || []).map((n) => [n.payee_key, n.payee]));
    allRules.forEach((r) => (r.payee = map[r.payee_key] || ""));
  }
  renderRules();

  // Skipped recurring months
  const items = await loadRecurring(), skipped = settings.skipped || [];
  $("setSkipped").innerHTML = skipped.length ? `<div class="card list-card">${skipped.map((id) => {
    const m = id.slice(-7), it = items.find((i) => id === recId(i, m));
    return `<div class="row txn"><div class="who"><b>${esc(it ? it.name : "Deleted entry")}</b><small>${monthName(m)}</small></div>
      <button class="btn due-btn" data-unskip="${esc(id)}">Undo skip</button></div>`;
  }).join("")}</div>` : `<p class="empty">None.</p>`;
}

function renderRules() {
  const q = $("ruleSearch").value.trim().toLowerCase();
  const list = allRules.filter((r) => !q || [r.payee, r.payee_key, r.category].join(" ").toLowerCase().includes(q));
  $("setRules").innerHTML = list.length ? `<div class="card list-card">${list.map((r) => `
    <div class="row txn"><div class="who"><b>${esc(r.payee || r.payee_key)}</b><small>${esc(r.payee ? r.payee_key + " · " : "")}${r.type} → ${esc(r.category)}</small></div>
      <button class="btn due-btn danger" data-delrule="${r.id}">Delete</button></div>`).join("")}</div>`
    : `<p class="empty">${allRules.length ? "No rule matches." : "No rules yet. Tick \"Always\" on Review to make one."}</p>`;
}

async function settingsClick(e) {
  const t = e.target;
  if (t.closest("[data-open]")) { t.closest(".set-item").querySelector(".set-edit").classList.toggle("hidden"); return; }

  const item = t.closest(".set-item");
  if (t.closest("[data-rename]")) {
    const to = item.querySelector("input").value.trim().replace(/\s+/g, " ");
    if (!to || to === item.dataset.cat) return;
    if (catsFor(item.dataset.type).some((c) => c.toLowerCase() === to.toLowerCase())) { alertNote("exists"); item.querySelector(".help").textContent = `"${to}" already exists — use Delete and move into it instead.`; return; }
    await moveCategory(item.dataset.type, item.dataset.cat, to, true, t);
  }
  if (t.closest("[data-delcat]")) {
    const b = t.closest("[data-delcat]");
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Tap again"; return; }
    await moveCategory(item.dataset.type, item.dataset.cat, item.querySelector("select").value, false, b);
  }
  if (t.closest("[data-delrule]")) {
    const b = t.closest("[data-delrule]");
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Tap again"; return; }
    const { error } = await db.from("exp_rules").delete().eq("id", b.dataset.delrule);
    if (error) { console.error("[exp] delete rule", error); return; }
    const r = allRules.find((x) => x.id === b.dataset.delrule);
    if (r) delete rules[r.payee_key];
    allRules = allRules.filter((x) => x.id !== b.dataset.delrule);
    log("rule deleted", r?.payee_key);
    renderRules();
  }
  if (t.closest("[data-unskip]")) {
    const id = t.closest("[data-unskip]").dataset.unskip;
    if (!(await saveSettings({ skipped: (settings.skipped || []).filter((x) => x !== id) }))) { log("unskipped", id); renderSettings(); }
  }
}

// Rename (keep=true: the new name replaces it in your list) or delete (move everything into an existing category)
async function moveCategory(type, from, to, keep, btn) {
  btn.disabled = true;
  const now = new Date().toISOString();
  for (const [table, extra] of [[TABLE, { updated_at: now }], ["exp_rules", {}], ["exp_recurring", {}]]) {
    const { error } = await db.from(table).update({ category: to, ...extra }).eq("type", type).eq("category", from);
    if (error) { console.error("[exp] move category", table, error); btn.disabled = false; return; }
  }
  const list = (myCats[type] || []).filter((c) => c !== from);
  if (keep) list.push(to);
  await saveSettings({ categories: { ...myCats, [type]: list } });
  Object.values(rules).forEach((r) => { if (r.type === type && r.category === from) r.category = to; });
  log(keep ? "category renamed" : "category deleted", type, from, "→", to);
  clearCache();
  renderSettings();
}

// Backup: every transaction, all time, as CSV (Supabase gives 1000 rows per call, so page through)
async function exportCsv() {
  const b = $("exportCsv"); b.disabled = true; $("exportNote").textContent = "Collecting…";
  const all = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await db.from(TABLE).select("*").order("txn_date").order("created_at").range(start, start + 999);
    if (error) { console.error("[exp] export", error); $("exportNote").textContent = "Couldn't export: " + error.message; b.disabled = false; return; }
    all.push(...data);
    if (data.length < 1000) break;
  }
  const cols = ["txn_date", "txn_time", "type", "amount", "is_refund", "category", "payee", "payee_key", "account", "note", "source", "ext_id"];
  const head = ["Date", "Time", "Type", "Amount", "Money back", "Category", "Payee", "UPI ID / A/c", "Account", "Note", "Source", "ID"];
  const cell = (v) => { const x = String(v ?? ""); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const csv = "\uFEFF" + [head, ...all.map((r) => cols.map((c) => r[c]))].map((row) => row.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `expenses-backup-${today()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  log("exported", all.length, "rows");
  $("exportNote").textContent = `Downloaded ${all.length} transactions.`;
  b.disabled = false;
}

// ================= 10. Small helpers =================
function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = fail; document.head.appendChild(s); });
}
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function rs(v) { return "₹" + Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }); }
function today() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
function thisMonth() { return today().slice(0, 7); }
function addMonths(m, n) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + n, 1);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}
// ₹46,842 → "₹46.8k" for tight spots; full ₹ under ₹10k
function rsShort(v) {
  v = Math.round(v);
  if (Math.abs(v) >= 100000) return "₹" + (v / 100000).toFixed(1).replace(/\.0$/, "") + "L";
  if (Math.abs(v) >= 10000) return "₹" + (v / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return rs(v);
}
function shortMonth(m) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString("en-IN", { month: "short" });
}
function monthName(m) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}
function dayName(d, withYear) {
  const [y, mo, da] = d.split("-").map(Number);
  return new Date(y, mo - 1, da).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) });
}
