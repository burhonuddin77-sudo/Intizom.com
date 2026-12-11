// Kunlik amallar serveri. Qo'shimcha kutubxona kerak emas (Node 18+).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ---- .env o'qish ----
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith("#") && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
} catch {}

const PORT = process.env.PORT || 3000;
const DEV = process.env.DEV_MODE === "true";
const SMS_TEXT = process.env.SMS_TEXT || "Kunlik amallar ilovasiga kirish kodi: {code}";
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "db.json");

// ---- oddiy fayl bazasi ----
let db = { users: {}, tokens: {}, days: {}, chat: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) }; } catch {}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DB_FILE, JSON.stringify(db), () => {}), 200);
}

// ---- kodlar (xotirada) ----
const codes = new Map();   // phone -> {hash, exp, tries, last}
const hourly = new Map();  // phone -> [timestamps]
const ipHits = new Map();  // ip -> [timestamps]
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

function limited(map, key, max, windowMs) {
  const now = Date.now();
  const arr = (map.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { map.set(key, arr); return true; }
  arr.push(now); map.set(key, arr); return false;
}

// ---- Eskiz SMS ----
let eskizToken = null;
async function eskizLogin() {
  const form = new FormData();
  form.append("email", process.env.ESKIZ_EMAIL || "");
  form.append("password", process.env.ESKIZ_PASSWORD || "");
  const r = await fetch("https://notify.eskiz.uz/api/auth/login", { method: "POST", body: form });
  const j = await r.json().catch(() => ({}));
  if (!j.data || !j.data.token) throw new Error("Eskiz login xato: " + JSON.stringify(j));
  eskizToken = j.data.token;
}
async function sendSms(phone, text) {
  if (DEV) { console.log(`[DEV] SMS -> ${phone}: ${text}`); return; }
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!eskizToken) await eskizLogin();
    const form = new FormData();
    form.append("mobile_phone", phone);
    form.append("message", text);
    form.append("from", process.env.ESKIZ_FROM || "4546");
    const r = await fetch("https://notify.eskiz.uz/api/message/sms/send", {
      method: "POST", headers: { Authorization: "Bearer " + eskizToken }, body: form,
    });
    if (r.status === 401) { eskizToken = null; continue; }
    if (!r.ok) throw new Error("Eskiz SMS xato: " + r.status + " " + (await r.text()));
    return;
  }
  throw new Error("Eskiz avtorizatsiya xato");
}

// ---- namoz vaqtlari (Andijon) ----
const timesCache = new Map();
async function prayerTimes(date) {
  if (timesCache.has(date)) return timesCache.get(date);
  const [y, m, d] = date.split("-");
  const url = `https://api.aladhan.com/v1/timings/${d}-${m}-${y}?latitude=40.7821&longitude=72.3442&method=99&methodSettings=15,null,15&school=1&timezonestring=Asia/Tashkent`;
  try {
    const r = await fetch(url);
    const j = await r.json();
    const t = j.data.timings;
    const arr = [t.Fajr, t.Dhuhr, t.Asr, t.Maghrib, t.Isha];
    timesCache.set(date, arr);
    return arr;
  } catch { return null; }
}

// ---- yordamchilar ----
function send(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 20000) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(s || "{}")); } catch { resolve({}); } });
  });
}
const validPhone = (p) => /^998\d{9}$/.test(p);
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);

// ---- server ----
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" });
      return res.end();
    }
    const url = new URL(req.url, "http://x");
    const route = url.pathname.replace(/^\/api\//, "");
    const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?";
    if (limited(ipHits, ip, 120, 60_000)) return send(res, 429, { error: "Juda ko'p so'rov" });

    if (route === "health") return send(res, 200, { ok: true });

    // 1) Kod yuborish
    if (route === "code" && req.method === "POST") {
      const { phone } = await readBody(req);
      if (!validPhone(phone)) return send(res, 400, { error: "Raqam 998XXXXXXXXX ko'rinishida bo'lsin" });
      const prev = codes.get(phone);
      if (prev && Date.now() - prev.last < 60_000) {
        const s = Math.ceil((60_000 - (Date.now() - prev.last)) / 1000);
        return send(res, 429, { error: `${s} soniyadan keyin qayta urinib ko'ring` });
      }
      if (limited(hourly, phone, 5, 3_600_000)) return send(res, 429, { error: "Soatiga 5 martadan ko'p kod olib bo'lmaydi" });
      const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
      try {
        await sendSms(phone, SMS_TEXT.replace("{code}", code));
      } catch (e) {
        console.error(e.message);
        return send(res, 502, { error: "SMS yuborib bo'lmadi" });
      }
      codes.set(phone, { hash: sha(phone + code), exp: Date.now() + 5 * 60_000, tries: 0, last: Date.now() });
      return send(res, 200, { ok: true });
    }

    // 2) Kodni tekshirish
    if (route === "verify" && req.method === "POST") {
      const { phone, code } = await readBody(req);
      const c = codes.get(phone);
      if (!c || Date.now() > c.exp) return send(res, 400, { error: "Kod eskirgan, qayta oling" });
      if (++c.tries > 5) { codes.delete(phone); return send(res, 429, { error: "Urinishlar ko'p, yangi kod oling" }); }
      if (sha(phone + String(code)) !== c.hash) return send(res, 400, { error: "Kod noto'g'ri" });
      codes.delete(phone);
      const token = crypto.randomBytes(24).toString("hex");
      db.tokens[token] = phone;
      db.users[phone] = db.users[phone] || { created: Date.now() };
      save();
      return send(res, 200, { token });
    }

    // Quyidagilar uchun token kerak
    const phone = db.tokens[req.headers["x-token"] || ""];
    if (!phone) return send(res, 401, { error: "Qayta kiring" });
    const date = url.searchParams.get("date") || "";
    if (!validDate(date)) return send(res, 400, { error: "Sana xato" });

    if (route === "day") {
      const key = phone + "|" + date;
      if (req.method === "GET") return send(res, 200, { state: db.days[key] || {}, times: await prayerTimes(date) });
      if (req.method === "PUT") {
        const body = await readBody(req);
        const clean = {};
        for (const k of Object.keys(body)) if (/^[a-z]\d?$|^book$/.test(k)) clean[k] = !!body[k];
        db.days[key] = clean; save();
        return send(res, 200, { ok: true });
      }
    }

    if (route === "chat") {
      const list = (db.chat[date] = db.chat[date] || []);
      if (req.method === "POST") {
        const b = await readBody(req);
        const text = String(b.text || "").trim().slice(0, 500);
        const name = String(b.name || "").trim().slice(0, 30) || "Mehmon";
        if (text) { list.push({ name, text, t: Date.now() }); if (list.length > 200) list.shift(); save(); }
      }
      return send(res, 200, list.slice(-50).map(({ name, text }) => ({ name, text })));
    }

    send(res, 404, { error: "Topilmadi" });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: "Server xatosi" });
  }
});

server.listen(PORT, () => console.log(`Server ${PORT}-portda ishlayapti` + (DEV ? " (DEV_MODE: SMS yuborilmaydi)" : "")));
