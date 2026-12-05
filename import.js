// =========================================================
// Expenses — Paytm file reader (no library, no outside CDN)
// Read top to bottom:
//   1. readSheets(file)   → .xlsx (or .csv) → [{ name, rows: [[cell, …], …] }]
//   2. parsePaytm(sheets) → { rows: [db rows], bad: [{ line, why }] }
//   3. Small parsers (date, time, amount, payee)
//
// How .xlsx works: it is a zip of XML files. The browser can unzip by itself
// (DecompressionStream), and read XML by itself (DOMParser). That's all we need.
// =========================================================

// ================= 1. File → sheets =================
async function readSheets(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b; // "PK"
  if (!isZip) {
    const text = new TextDecoder().decode(buf);
    if (/^\s*<|\x00/.test(text.slice(0, 200))) throw new Error("This looks like an old .xls file. Open it and Save As .xlsx, then try again.");
    return [{ name: file.name, rows: parseCsv(text) }];
  }
  const files = await unzip(buf);
  const xml = (path) => files[path] ? new DOMParser().parseFromString(files[path], "application/xml") : null;

  // Shared strings: most text cells point into this list
  const shared = [];
  const ss = xml("xl/sharedStrings.xml");
  if (ss) for (const si of ss.getElementsByTagName("si"))
    shared.push([...si.getElementsByTagName("t")].map((t) => t.textContent).join(""));

  // Sheet names → sheet files
  const wb = xml("xl/workbook.xml"), rels = xml("xl/_rels/workbook.xml.rels");
  const target = {};
  for (const r of rels.getElementsByTagName("Relationship")) target[r.getAttribute("Id")] = r.getAttribute("Target");
  const sheets = [];
  for (const s of wb.getElementsByTagName("sheet")) {
    const rid = s.getAttribute("r:id") || s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    let path = (target[rid] || "").replace(/^\//, "");
    if (!path.startsWith("xl/")) path = "xl/" + path;
    const doc = xml(path);
    if (doc) sheets.push({ name: s.getAttribute("name"), rows: sheetRows(doc, shared) });
  }
  console.log("[exp] sheets", sheets.map((s) => `${s.name}: ${s.rows.length} rows`));
  return sheets;
}

function sheetRows(doc, shared) {
  const rows = [];
  for (const r of doc.getElementsByTagName("row")) {
    const row = [];
    for (const c of r.getElementsByTagName("c")) {
      const col = colIndex(c.getAttribute("r") || "");
      const t = c.getAttribute("t"), v = c.getElementsByTagName("v")[0]?.textContent;
      let val;
      if (t === "s") val = shared[Number(v)] ?? "";
      else if (t === "inlineStr") val = [...c.getElementsByTagName("t")].map((x) => x.textContent).join("");
      else if (t === "str" || t === "b" || t === "e") val = v ?? "";
      else val = v == null || v === "" ? "" : Number(v); // number (dates are numbers too)
      row[col >= 0 ? col : row.length] = val;
    }
    rows.push(Array.from(row, (x) => x ?? ""));
  }
  return rows;
}
function colIndex(ref) { // "C12" → 2
  const letters = ref.replace(/[^A-Z]/g, "");
  if (!letters) return -1;
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

// Minimal zip reader: central directory → each file → inflate
async function unzip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a valid .xlsx file.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let k = 0; k < count; k++) {
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!/\.(xml|rels)$/.test(name)) continue; // only text parts matter
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = buf.subarray(start, start + size);
    let bytes;
    if (method === 0) bytes = data;
    else if (method === 8) bytes = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    else continue;
    out[name] = new TextDecoder().decode(bytes);
  }
  return out;
}

function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ================= 2. Sheets → database rows =================
// Paytm columns: Date | Time | Transaction Details | Other Transaction Details (UPI ID or A/c No) |
//                Your Account | Amount | UPI Ref No. | Order ID | Remarks | Tags | Comment
const COLS = {
  date: /^date$/, time: /^time$/, details: /^transaction details/, other: /^other transaction details/,
  account: /^your account/, amount: /^amount/, upi: /^upi ref/, order: /^order id/,
  remarks: /^remarks/, tags: /^tags/, comment: /^comment/,
};

function parsePaytm(sheets) {
  // Find the header row (Paytm puts title rows above it, and may have a summary sheet)
  let sheet = null, h = -1, idx = null;
  for (const s of sheets) {
    for (let i = 0; i < Math.min(s.rows.length, 40); i++) {
      const cells = s.rows[i].map((c) => String(c).trim().toLowerCase());
      const found = {};
      for (const [k, re] of Object.entries(COLS)) found[k] = cells.findIndex((c) => re.test(c));
      if (found.date >= 0 && found.amount >= 0 && found.details >= 0) { sheet = s; h = i; idx = found; break; }
    }
    if (sheet) break;
  }
  if (!sheet) throw new Error("Couldn't find the Paytm columns (Date, Transaction Details, Amount). Is this the Paytm statement?");
  console.log("[exp] header found in sheet", sheet.name, "row", h + 1, idx);

  const get = (r, k) => idx[k] >= 0 ? r[idx[k]] ?? "" : "";
  const rows = [], bad = [];
  for (let i = h + 1; i < sheet.rows.length; i++) {
    const r = sheet.rows[i], line = i + 1;
    if (r.every((c) => String(c).trim() === "")) continue;                // blank line
    const date = parseDate(get(r, "date"));
    const amt = parseAmount(get(r, "amount"));
    if (!date) { bad.push({ line, why: "no valid date: " + get(r, "date") }); continue; }
    if (!amt) { bad.push({ line, why: "no valid amount: " + get(r, "amount") }); continue; }

    const details = String(get(r, "details")).trim();
    const time = parseTime(get(r, "time"));
    const ref = String(get(r, "upi")).trim(), order = String(get(r, "order")).trim();
    // Money in or out? Use the +/- sign; if there is none, read the words ("Paid to" = out, "Received from" = in)
    const credit = amt.sign ? amt.sign > 0 : /^(received|money received|refund|cashback)/i.test(details);
    const tag = String(get(r, "tags")).replace(/#/g, "").trim();
    rows.push({
      txn_date: date,
      txn_time: time,
      type: "expense",
      is_refund: credit,                                 // money in on Paytm = money back (change it if it was income)
      amount: amt.value,
      payee: cleanPayee(details),
      payee_key: String(get(r, "other")).trim().toLowerCase(),
      account: String(get(r, "account")).trim(),
      category: "",                                     // filled by categorize() in the app
      note: [get(r, "remarks"), get(r, "comment")].map((x) => String(x).trim()).filter(Boolean).join(" · "),
      source: "paytm",
      ext_id: "p-" + (ref || order || [date, time, credit ? "+" : "-", amt.value, details].join("|")),
      raw: Object.fromEntries(sheet.rows[h].map((name, c) => [String(name).trim() || "col" + c, r[c] ?? ""])),
      _tag: tag,                                        // Paytm tag → category hint (not saved)
    });
  }
  console.log("[exp] parsed", rows.length, "rows,", bad.length, "bad", bad);
  return { rows, bad };
}

// ================= 3. Small parsers =================
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function parseDate(v) {
  if (typeof v === "number" && v > 20000 && v < 80000) {          // Excel date serial
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return iso(m[1], m[2], m[3]);                  // 2026-12-05
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/))) return iso(m[3], m[2], m[1]);     // 05/12/2026 (Indian: day first)
  if ((m = s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3})[A-Za-z]*[\s\-,]+(\d{2,4})/))) return iso(m[3], MONTHS[m[2].toLowerCase()], m[1]); // 05 Dec 2026
  return null;
}
function iso(y, mo, d) {
  y = Number(y); mo = Number(mo); d = Number(d);
  if (y < 100) y += 2000;
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseTime(v) {
  if (typeof v === "number" && v >= 0 && v < 1) {                  // Excel time = fraction of a day
    const sec = Math.round(v * 86400);
    return [sec / 3600, (sec % 3600) / 60, sec % 60].map((x) => String(Math.floor(x)).padStart(2, "0")).join(":");
  }
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?/i);
  if (!m) return null;
  let hh = Number(m[1]);
  if (m[4]) { const pm = m[4].toLowerCase() === "pm"; if (pm && hh < 12) hh += 12; if (!pm && hh === 12) hh = 0; }
  return `${String(hh).padStart(2, "0")}:${m[2]}:${m[3] || "00"}`;
}

// "-450.00" → sign -1, "+ Rs. 90" → sign 1, "450" → sign 0 (unknown), 450 (number) → sign 0
function parseAmount(v) {
  if (typeof v === "number") return v ? { sign: v < 0 ? -1 : 0, value: Math.abs(v) } : null;
  const s = String(v).trim();
  const n = Number(s.replace(/[^\d.]/g, ""));
  if (!(n > 0)) return null;
  const sign = /^\s*-/.test(s) || /\bdr\b|debit/i.test(s) ? -1 : /^\s*\+/.test(s) || /\bcr\b|credit/i.test(s) ? 1 : 0;
  return { sign, value: Math.round(n * 100) / 100 };
}

// "Paid to Swiggy Limited" → "Swiggy Limited"
function cleanPayee(s) {
  // "Automatic payment of ₹1950 setup for Google Play" → "Google Play"; "Bill Payment for DGVCL 00806…" → "DGVCL 00806…"
  return s.replace(/^(automatic payment( of \S+ setup)? for|auto ?pay(ment)? for|paid to|money sent to|sent to|received from|money received from|refund from|transfer to|transferred to|payment to|paid for|recharge of|bill payment (for|of))\s+/i, "").replace(/\s{2,}/g, " ").trim() || s;
}
