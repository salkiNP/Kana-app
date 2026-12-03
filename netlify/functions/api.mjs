// Kana & Kanji – family profiles and progress sync.
// All routes live under /api/*. Data is stored in Netlify Blobs (site-wide store "kana").
//
// Secrets: set MASTER_PASSWORD as an environment variable in Netlify
// (Project configuration → Environment variables, scope: Functions). Never put it in code.
import { getStore } from "@netlify/blobs";
import { scryptSync, randomBytes, randomUUID, timingSafeEqual, createHmac } from "node:crypto";

const STORE = "kana";
const MAX_PROFILES = 20;
const TOKEN_DAYS = 365;
const PIN_FAILS_BEFORE_LOCK = 5;
const MASTER_FAILS_BEFORE_LOCK = 5;

const store = () => getStore({ name: STORE, consistency: "strong" });
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const fail = (error, status = 400, extra = {}) => json({ error, ...extra }, status);
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k]);

/* ---------- helpers ---------- */
function hashPin(pin, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(pin, salt, 32).toString("hex") };
}
function sameHex(a, b) {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
function sameText(a, b) {
  // compare via hashes so length differences do not leak timing
  const h = (s) => createHmac("sha256", "cmp").update(String(s)).digest();
  return timingSafeEqual(h(a), h(b));
}
async function secret(s) {
  let v = await s.get("secret");
  if (!v) {
    v = randomBytes(32).toString("hex");
    await s.set("secret", v, { onlyIfNew: true });
    v = (await s.get("secret")) || v;
  }
  return v;
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function makeToken(s, id) {
  const body = b64({ p: id, e: Date.now() + TOKEN_DAYS * 864e5 });
  const sig = createHmac("sha256", await secret(s)).update(body).digest("base64url");
  return `${body}.${sig}`;
}
async function readToken(s, req) {
  const m = /^Bearer (.+)\.(.+)$/.exec(req.headers.get("authorization") || "");
  if (!m) return null;
  const sig = createHmac("sha256", await secret(s)).update(m[1]).digest("base64url");
  if (sig.length !== m[2].length || !timingSafeEqual(Buffer.from(sig), Buffer.from(m[2]))) return null;
  try {
    const { p, e } = JSON.parse(Buffer.from(m[1], "base64url").toString());
    if (!p || e < Date.now()) return null;
    const list = await profiles(s);
    return list.find((x) => x.id === p) || null;
  } catch { return null; }
}
const profiles = async (s) => (await s.get("profiles", { type: "json" })) || [];
const cleanName = (n) => String(n || "").replace(/\s+/g, " ").trim().slice(0, 20);
const validPin = (p) => /^\d{4}$/.test(String(p || ""));

// lock bookkeeping: {fails, until}
function lockedFor(rec) {
  return rec?.until && rec.until > Date.now() ? Math.ceil((rec.until - Date.now()) / 1000) : 0;
}
async function checkMaster(s, given) {
  const master = env("MASTER_PASSWORD");
  if (!master) return fail("Huvudlösenordet är inte inställt på servern ännu (MASTER_PASSWORD i Netlify).", 503);
  const lock = (await s.get("lock-master", { type: "json" })) || { fails: 0 };
  const wait = lockedFor(lock);
  if (wait) return fail(`För många felaktiga försök. Vänta ${Math.ceil(wait / 60)} min.`, 429, { lockedFor: wait });
  if (!sameText(given || "", master)) {
    lock.fails = (lock.fails || 0) + 1;
    if (lock.fails >= MASTER_FAILS_BEFORE_LOCK) { lock.until = Date.now() + 15 * 60e3; lock.fails = 0; }
    await s.setJSON("lock-master", lock);
    return fail("Fel huvudlösenord.", 401);
  }
  if (lock.fails) await s.setJSON("lock-master", { fails: 0 });
  return null; // ok
}

// merge two progress maps {itemId: {l, s, t}} – newest entry wins
function merge(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (!v || typeof v !== "object") continue;
    const o = out[k];
    if (!o || (v.t || 0) > (o.t || 0) || (!v.t && !o.t && (v.s || 0) > (o.s || 0))) out[k] = v;
  }
  return out;
}
function sanitize(p) {
  const out = {};
  if (!p || typeof p !== "object") return out;
  for (const [k, v] of Object.entries(p).slice(0, 5000)) {
    if (typeof k !== "string" || k.length > 40 || !v || typeof v !== "object") continue;
    out[k] = { l: Math.max(0, Math.min(5, v.l | 0)), s: Math.max(0, v.s | 0), t: Math.max(0, Number(v.t) || 0) };
  }
  return out;
}
async function body(req) {
  const text = await req.text();
  if (text.length > 400_000) throw new Error("too large");
  return text ? JSON.parse(text) : {};
}

/* ---------- routes ---------- */
export default async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const s = store();
  let b = {};
  if (req.method !== "GET") {
    try { b = await body(req); } catch { return fail("Ogiltig förfrågan."); }
  }

  try {
    // list profiles (names only) for the login screen
    if (route === "profiles" && req.method === "GET") {
      return json({ profiles: (await profiles(s)).map(({ id, name }) => ({ id, name })) });
    }

    // create a profile – needs the master password
    if (route === "profiles" && req.method === "POST") {
      const bad = await checkMaster(s, b.master); if (bad) return bad;
      const name = cleanName(b.name);
      if (!name) return fail("Skriv ett namn.");
      if (!validPin(b.pin)) return fail("PIN-koden ska vara fyra siffror.");
      const list = await profiles(s);
      if (list.length >= MAX_PROFILES) return fail("Max antal profiler är nått.");
      if (list.some((p) => p.name.toLowerCase() === name.toLowerCase())) return fail("Det finns redan en profil med det namnet.");
      const id = randomUUID().slice(0, 8);
      await s.setJSON(`pin/${id}`, { ...hashPin(b.pin), fails: 0 });
      await s.setJSON(`progress/${id}`, { items: sanitize(b.progress), updated: Date.now() });
      list.push({ id, name, created: Date.now() });
      await s.setJSON("profiles", list);
      return json({ profile: { id, name }, token: await makeToken(s, id) }, 201);
    }

    // log in to a profile with its PIN
    if (route === "login" && req.method === "POST") {
      const p = (await profiles(s)).find((x) => x.id === b.id);
      if (!p) return fail("Profilen finns inte.", 404);
      const rec = await s.get(`pin/${p.id}`, { type: "json" });
      if (!rec) return fail("Profilen saknar PIN-kod.", 500);
      const wait = lockedFor(rec);
      if (wait) return fail(`Profilen är spärrad. Försök igen om ${Math.ceil(wait / 60)} min.`, 429, { lockedFor: wait });
      const ok = validPin(b.pin) && sameHex(hashPin(String(b.pin), rec.salt).hash, rec.hash);
      if (!ok) {
        rec.fails = (rec.fails || 0) + 1;
        let left = PIN_FAILS_BEFORE_LOCK - rec.fails;
        if (left <= 0) { // lock, longer each time: 5, 10, 20 … max 60 min
          rec.locks = (rec.locks || 0) + 1;
          rec.until = Date.now() + Math.min(60, 5 * 2 ** (rec.locks - 1)) * 60e3;
          rec.fails = 0; left = 0;
        }
        await s.setJSON(`pin/${p.id}`, rec);
        return left
          ? fail(`Fel PIN-kod. ${left} försök kvar.`, 401, { attemptsLeft: left })
          : fail(`Fel PIN-kod. Profilen är spärrad i ${Math.round((rec.until - Date.now()) / 60e3)} min.`, 429, { lockedFor: Math.ceil((rec.until - Date.now()) / 1000) });
      }
      if (rec.fails || rec.locks || rec.until) await s.setJSON(`pin/${p.id}`, { salt: rec.salt, hash: rec.hash, fails: 0 });
      return json({ profile: { id: p.id, name: p.name }, token: await makeToken(s, p.id) });
    }

    // read / save progress for the logged-in profile
    if (route === "progress") {
      const p = await readToken(s, req);
      if (!p) return fail("Logga in igen.", 401);
      const cur = (await s.get(`progress/${p.id}`, { type: "json" })) || { items: {} };
      if (req.method === "GET") return json({ progress: cur.items, updated: cur.updated || 0 });
      if (req.method === "PUT") {
        const items = merge(cur.items, sanitize(b.progress));
        await s.setJSON(`progress/${p.id}`, { items, updated: Date.now() });
        return json({ progress: items });
      }
    }

    // parent tools – need the master password
    if (route === "admin" && req.method === "POST") {
      const bad = await checkMaster(s, b.master); if (bad) return bad;
      const list = await profiles(s);
      if (b.action === "check") return json({ ok: true, profiles: list.map(({ id, name }) => ({ id, name })) });
      const i = list.findIndex((x) => x.id === b.id);
      if (i < 0) return fail("Profilen finns inte.", 404);
      if (b.action === "setpin") {
        if (!validPin(b.pin)) return fail("PIN-koden ska vara fyra siffror.");
        await s.setJSON(`pin/${b.id}`, { ...hashPin(b.pin), fails: 0 });
        return json({ ok: true });
      }
      if (b.action === "rename") {
        const name = cleanName(b.name);
        if (!name) return fail("Skriv ett namn.");
        if (list.some((p, j) => j !== i && p.name.toLowerCase() === name.toLowerCase())) return fail("Det finns redan en profil med det namnet.");
        list[i].name = name; await s.setJSON("profiles", list);
        return json({ ok: true });
      }
      if (b.action === "delete") {
        list.splice(i, 1); await s.setJSON("profiles", list);
        await s.delete(`pin/${b.id}`); await s.delete(`progress/${b.id}`);
        return json({ ok: true });
      }
      return fail("Okänd åtgärd.");
    }

    return fail("Hittades inte.", 404);
  } catch (e) {
    console.error(e);
    return fail("Något gick fel på servern.", 500);
  }
};

export const config = { path: "/api/*" };
