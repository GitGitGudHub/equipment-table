/* Gear optimizer for AdVenture Capitalist (current game and legacy Steam client).
 *
 * The page sets window.GEAR_OPT = {version: "live" | "legacy"} and provides the
 * markup ids used below. Everything runs in the browser: equipment.csv is loaded
 * from ../equipment/, owned levels are read from the collection tracker's cookies.
 *
 * Model (both versions, verified against the decompiled clients; the offline
 * optimizer in the AdCapMenu mod repo, tools/gear-opt, is the reference):
 *   - Same-kind equipment effects ADD into one pool per kind; location/target only
 *     decide whether a piece works on the current board.
 *   - A piece's value is (Intensity + (Level - 1) x GrowthRate) x SetFactor.
 *     Max level is NOT a cap: the games read the owned count unclamped, so a piece
 *     above its max level keeps growing.
 *   - SetFactor = the suit's bonus for head/shirt/pants when all three pieces of
 *     a "suit pieces effect boost" suit are worn; badges never get it.
 *   Live score:
 *     speed (1 + S) x angels (1 + P/(1 + P b) x A) x tap booster (1 + w B)
 *     x output, where output and the ad boost share ONE additive pool:
 *       boost off: 1 + O                      (O > 0; "+1" base restoration)
 *       boost on : [O > 0] + O + E + Ad       (E = ad boost strength, e.g. 2)
 *     time-averaged over the ad-boost uptime u, relative to wearing nothing.
 *   Legacy score:
 *     speed (1 + S) x angels (same form) x profit (T + O) / T, where T is the
 *     venture's profit multiplier sum (shop multipliers + ad boost + profit
 *     booster E x (1 + booster gear) + subscription), time-averaged over the ad
 *     and booster uptimes. Booster recharge gear shortens the recharge.
 * Search: exact. The score only depends on pool sums and rises with each of
 * them, so per clothing slot only the best piece of each kind can be part of a
 * non-suit optimum; complete suits are added explicitly, and only the top three
 * badges per kind can matter.
 */
"use strict";
(() => {
const CFG = window.GEAR_OPT || {version: "live"};
const LIVE = CFG.version === "live";
const $ = id => document.getElementById(id);
const SLOTS = ["head", "shirt", "pants", "badge"];
const SLOT_LABEL = ["Head", "Shirt", "Pants", "Badge", "Badge", "Badge"];

// ---- Contexts -----------------------------------------------------------------
const LIVE_PLANETS = [["earth", "Earth"], ["moon", "Moon"], ["mars", "Mars"], ["vacationisland", "More Seasons Resort"]];
const LIVE_EVENTS = [
  ["allstar", "Capitalist Cakeday"], ["arcade", "Insert Coins to Continue"], ["blackfriday", "Black & Blue Friday"],
  ["cartoon", "Saturday Morning Fever"], ["capcom", "Dungeons & Dividends"], ["easter", "Making it Rain"],
  ["time", "Excellent AdVenture"], ["halloween", "Gates of Heck"], ["holiday", "Capitalist Carol"],
  ["fusfood", "Let Them Cook"], ["space", "Live Rich and Profit"], ["sports", "Live Your Profits"],
  ["medieval", "Cashalot"], ["music", "Cashella"], ["xmas", "Merry Merger"], ["newyears", "New You Resolutions"],
  ["halloweenblockparty", "Nightmare on Easy Street"], ["profitabowl", "Profit-A-Bowl"], ["hero", "Root of All Evil"],
  ["thanksgiving", "Thanks-Gizmo"], ["themepark", "1% Land"], ["valentines", "For the Love of Money"],
];
const LIVE_PVP = [["profitmasters", "Profit Wars"], ["anime", "Clash of Cash"]];
// Board-wide profit boosters ("ProfitCaster", tap booster): effect, active s, refill s.
// From the wiki event pages (adventure-capitalist.fandom.com, read 2027-01-01);
// arcade and Mars match the game's own config. "assumed" = the wiki gives no refill.
const BOOSTERS = {
  themepark: {e: 33, act: 10, rech: 10800, name: "Line Skip 3000"},
  allstar: {e: 15, act: 9, rech: 14400, name: "Cash Fountain"},
  arcade: {e: 15, act: 10, rech: 14400, name: "Button Masher", src: LIVE ? "game" : "wiki"},
  time: {e: 15, act: 9.9, rech: 14400, name: "Skip Time Machine"},
  space: {e: 12, act: 10, rech: 14400},
  sports: {e: 9, act: 10, rech: 14400, name: "Profit Enhancers"},
  easter: {e: 12, act: 10, rech: 14400, name: "Lucky Charmer"},
  profitabowl: {e: 12, act: 10, rech: 14400, name: "Electrolytning"},
  cartoon: {e: 20, act: 10, rech: 10800, name: "Channel Surfer"},
  thanksgiving: {e: 11, act: 10, rech: 14400, name: "Profit Baster"},
  holiday: {e: 12, act: 30, rech: 10800, name: "Gift Booster Deluxe"},
  halloweenblockparty: {e: 12, act: 10, rech: 10800, name: "Run For It!"},
  medieval: {e: 9, act: 9, rech: 14400, name: "Profit-Seer 3000", assumed: true},
  xmas: {e: 25, act: 10, rech: 14400, name: "Wrapper 3000", assumed: true},
  // Live Mars: the game config (x2, 30 s, 3 h). Legacy: the wiki's Mars page (2 h; duration not given, 30 s assumed).
  mars: LIVE ? {e: 2, act: 30, rech: 10800, name: "Profit Martians", src: "game"}
             : {e: 2, act: 30, rech: 7200, name: "Profit Martians", actAssumed: true},
  // No booster that hits every business:
  halloween: {none: "This event has no booster."}, hero: {none: "This event has no booster."},
  newyears: {none: "This event has no booster."},
  blackfriday: {none: "This event's booster hits one random business, not the whole board."},
  fusfood: {none: "This event's booster hits one business at a time, not the whole board."},
  earth: {none: "Earth has no booster."}, moon: {none: "The Moon has no booster."},
};
const LEGACY_BOOSTER_KEY = {
  ThemePark: "themepark", Arcade: "arcade", TimeTravel: "time", Space: "space", Sports: "sports",
  Easter: "easter", ProfitABowl: "profitabowl", Cartoon: "cartoon", ThanksGiving: "thanksgiving",
  Holiday: "holiday", HalloweenBlockParty: "halloweenblockparty", Medieval: "medieval", Xmas: "xmas",
  Mars: "mars", Halloween: "halloween", SuperHero: "hero", NewYears: "newyears", BlackFriday: "blackfriday",
  Earth: "earth", Moon: "moon",
};
const boosterFor = key => BOOSTERS[LIVE ? key : LEGACY_BOOSTER_KEY[key]];
const LEGACY_PLANETS = ["Earth", "Moon", "Mars"];
const LEGACY_EVENT_NAMES = {
  Arcade: "Insert Coins to Continue", BlackFriday: "Black & Blue Friday", Cartoon: "Saturday Morning Fever",
  Easter: "Easter", Halloween: "Halloween", HalloweenBlockParty: "Nightmare on Easy Street", Holiday: "Holiday",
  Medieval: "Cashalot", Music: "Cashella", NewYears: "New Year's", ProfitABowl: "Profit-A-Bowl",
  Space: "Live Rich and Profit", SuperHero: "Root of All Evil", Sports: "Live Your Profits",
  ThanksGiving: "Thanksgiving", ThemePark: "1% Land", TimeTravel: "Excellent AdVenture", Valentines: "Valentine's",
  Xmas: "Christmas",
};
const PREMIUM_ONLY = new Set([           // only from the premium suit gacha (live)
  "equipment.head.kpop", "equipment.shirt.kpop", "equipment.pants.kpop",
  "equipment.head.10year.output.all.decadence", "equipment.shirt.10year.output.all.decadence",
  "equipment.pants.10year.output.all.decadence",
]);

// Kind codes. "g" suffix = aimed at one business (only counts in focus mode).
const KIND_LABEL = {
  out: "Profit", outg: "Profit (one business)", spd: "Speed", spdg: "Speed (one business)",
  ang: "Angel bonus", ad: LIVE ? "Flex Credit boost" : "Ad boost", bb: "Booster bonus", brc: "Booster recharge",
};

// ---- CSV --------------------------------------------------------------------
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = ""; rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.length > 1 || r[0] !== "");
}

let pieces = [];                 // every equippable row
const businessNames = new Map(); // business key -> display name
const eventNames = new Map();    // legacy event key -> name parsed from descriptions

function businessFromDesc(desc) {
  const m = /(?:speed|profit) of (?:your )?(.+?) (?:on|in) (?:the )?/.exec(desc || "");
  return m ? m[1] : null;
}

function loadPieces(text) {
  const [head, ...rows] = parseCSV(text);
  const C = Object.fromEntries(head.map((h, i) => [h.trim(), i]));
  const g = (r, k) => (C[k] === undefined ? "" : r[C[k]] || "");
  for (const r of rows) {
    const slot = SLOTS.indexOf(g(r, "type"));
    if (slot < 0) continue;
    const id = g(r, "id");
    if (id.includes("erroritem")) continue;
    const eff = g(r, "modifier_effect"), tgt = g(r, "modifier_target"), loc = g(r, "modifier_location");
    const desc = g(r, "description_en");
    let kind = null, business = null;
    if (LIVE) {
      if (eff === "output" || eff === "equipment.speed") {
        const base = eff === "output" ? "out" : "spd";
        if (tgt === "generators") kind = base;
        else if (tgt.startsWith("generator.")) { kind = base + "g"; business = tgt.slice("generator.".length); }
      } else if (eff === "angel.equipment.bonus" && tgt === "angels") kind = "ang";
      else if (eff === "ad.output") kind = "ad";
      else if (eff === "booster.bonus") kind = "bb";
    } else {
      const split = loc.indexOf(":");
      if (eff === "VentureProfitBoost" || eff === "VentureSpeedBoost") {
        const base = eff === "VentureProfitBoost" ? "out" : "spd";
        if (split < 0) kind = base; else { kind = base + "g"; business = loc; }
      } else if (eff === "AngelEffectivenessPercent") kind = "ang";
      else if (eff === "BoosterBonus") kind = "bb";
      else if (eff === "BoosterRecharge") kind = "brc";
      if (split < 0 && loc && !LEGACY_PLANETS.includes(loc) && loc !== "AllEvents" && loc !== "AllPlanets") {
        const m = /in the (.+?) [Ee]vent/.exec(desc);
        if (m && !eventNames.has(loc)) eventNames.set(loc, m[1]);
      }
      if (split > 0) {
        const ev = loc.slice(0, split);
        const m = /in the (.+?) [Ee]vent/.exec(desc);
        if (m && !LEGACY_PLANETS.includes(ev) && !eventNames.has(ev)) eventNames.set(ev, m[1]);
      }
    }
    if (business && !businessNames.has(business)) {
      const n = businessFromDesc(desc);
      businessNames.set(business, n || business.split(/[.:]/).pop());
    }
    const setType = g(r, "set_modifier_type").toLowerCase();
    pieces.push({
      id, slot, kind, business, loc, name: g(r, "name_en") || id,
      I: +g(r, "modifier_intensity") || 0, G: +g(r, "growth_rate") || 0,
      max: Math.max(1, parseInt(g(r, "max_level"), 10) || 1),
      group: g(r, "group_id"),
      setBonus: setType === "suitpieceseffectboost" ? (+g(r, "set_bonus") || 1) : 1,
      setName: g(r, "set_name"),
      premium: LIVE && PREMIUM_ONLY.has(id),
    });
  }
}

// ---- Collection tracker cookies (same format as ../collection/) -----------------
function hashKey(id) {                              // FNV-1a 32-bit, mod 36^5
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(id)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return (h % 60466176).toString(36).padStart(5, "0");
}
function readOwned() {
  const prefix = LIVE ? "adcap_collection_" : "adcap_legacy_collection_";
  const jar = {};
  for (const part of document.cookie.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) jar[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  let s = "";
  for (let n = 0; (prefix + n) in jar; n++) s += jar[prefix + n];
  const owned = new Map();
  if (!s || s[0] !== "1" || (s.length - 1) % 7) return owned;
  const byKey = new Map(pieces.map(p => [hashKey(p.id), p.id]));
  for (let i = 1; i < s.length; i += 7) {
    const id = byKey.get(s.slice(i, i + 5));
    if (id) owned.set(id, Math.max(1, parseInt(s.slice(i + 5, i + 7), 36) || 1));
  }
  return owned;
}

// ---- Connections tracker cookies (../connections/) -----------------------------
// Same 7-char entries (hash + 2 base-36 chars): a card's copy count, or "00" for a
// claimed milestone (ignored here). Page tier = the lowest card tier on the page
// (CollectablePageModel: silver 1, gold 3, platinum 10 copies of every card).
let connCards = [];              // {page, id, inv} from ../connections/connections.csv
let colTiers = null;             // page id -> tier 0-3, null = tracker never used here
function loadConnCards(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  const head = lines.shift().split(",");
  const P = head.indexOf("page"), I = head.indexOf("id"), V = head.indexOf("inventory_id");
  // page, order, id and inventory_id come before any quoted field
  connCards = lines.map(l => { const f = l.split(","); return {page: f[P], id: f[I], inv: f[V]}; });
}
function readColTiers() {
  const s = AdCapSave.readCookie("adcap_connections_");
  if (!s || s[0] !== "1" || (s.length - 1) % 7) return null;
  const counts = new Map();
  for (let i = 1; i < s.length; i += 7) counts.set(s.slice(i, i + 5), parseInt(s.slice(i + 5, i + 7), 36) || 0);
  const tiers = new Map();
  for (const c of connCards) {
    const n = counts.get(hashKey(c.id)) || 0;
    const t = n >= 10 ? 3 : n >= 3 ? 2 : n >= 1 ? 1 : 0;
    tiers.set(c.page, Math.min(tiers.has(c.page) ? tiers.get(c.page) : 3, t));
  }
  return tiers;
}
const TIER_WORD = ["no tier yet", "silver", "gold", "platinum"];
function colTierFor(key) {       // tier from the tracker, or null if it doesn't know
  if (!colTiers || !colTiers.has(key)) return null;
  return colTiers.get(key);
}

// ---- Settings -----------------------------------------------------------------
const num = (id, def) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : def; };
const val = id => $(id)?.value;

function contextInfo() {
  const v = val("ctx") || "";
  const [type, key] = v.split(":");
  return {type, key};
}

function functional(p, ctx, focus) {
  if (!p.kind) return false;
  if (LIVE) {
    let locs;
    if (ctx.type === "planet") locs = ["all", "evergreen", "planets", "balance." + ctx.key];
    else if (ctx.type === "event") locs = ["all", "evergreen", "events", "balance." + ctx.key];
    else if (ctx.type === "anyevent") locs = ["all", "evergreen", "events"];
    else locs = ["all", "ltd", "balance." + ctx.key];
    if (!locs.includes(p.loc)) return false;
    if (p.business) return focus === p.business;
    return true;
  }
  const isEvent = ctx.type !== "planet";
  const loc = p.loc;
  if (p.business) {                                 // "Planet:venture"
    return focus === p.business && loc.split(":")[0] === ctx.key;
  }
  if (!loc) return true;
  if (isEvent) return loc === "AllEvents" || (ctx.type === "event" && loc === ctx.key);
  return loc === "AllPlanets" || loc === ctx.key;
}

function readSettings() {
  const ctx = contextInfo();
  const s = {ctx, focus: val("focus") || "", pool: val("pool"), levelMode: val("levelMode"),
             level: Math.max(1, Math.round(num("levelN", 10))), noPremium: $("noPremium")?.checked};
  // Angels: coefficient P / (1 + P b); "lots" = the ceiling 1/b.
  const b = Math.max(0, num("angelPct", 2)) / 100;
  const am = val("angelMode");
  if (am === "none") s.angelCoef = 0;
  else if (am === "count") { const P = Math.max(0, num("angelCount", 0)); s.angelCoef = P / (1 + P * b); }
  else s.angelCoef = b > 0 ? 1 / b : 1e12;
  // Ad boost uptime and strength.
  const adm = val("adMode");
  s.adU = adm === "always" ? 1 : adm === "custom" ? Math.min(1, Math.max(0, num("adUptime", 0) / 100)) : 0;
  // Strength: x2 base (every planet and event config) + 2 per "Ad boost" shop upgrade
  // (consumable ad.watch.multiplier, stacks, planets only) + 2 when this board's
  // collection page is at silver (CollectableSilverRewardValue, own balance only).
  // Collection page tier for this board (0 none, 1 silver, 2 gold, 3 platinum; each
  // includes the ones below). CollectablePageModel: silver = ad boost +2, gold =
  // "speed" FromPercentIncremental(1/5) -> cycle divisor 1 + 5 + S (EQUIPMENT.md 7),
  // platinum = "output" FromPercentIncremental(25), the same pool as output gear.
  // "auto" follows the Connections tracker (no data or no page for this board = 0).
  const ct = val("colTier");
  s.colTier = !LIVE ? 0 : ct === "auto" ? colTierFor(ctx.key) || 0
    : Math.max(0, Math.min(3, parseInt(ct, 10) || 0));
  s.colSpeed = s.colTier >= 2 ? 5 : 0;
  s.colProfit = s.colTier >= 3 ? 25 : 0;
  s.adE = 2 + (ctx.type === "planet" ? 2 * Math.max(0, Math.round(num("adUpgrades", 0))) : 0)
        + (s.colTier >= 1 ? 2 : 0);
  // Booster.
  s.boostMode = val("boostMode");
  s.boostE = Math.max(0, num("boostE", 2));
  s.boostAct = Math.max(0, num("boostAct", 30));
  s.boostRech = Math.max(0, num("boostRech", 10800));
  if (LIVE) {
    if (s.boostMode === "always") s.tapW = 1;
    else if (s.boostMode === "cycle") {
      const u = s.boostAct + s.boostRech > 0 ? s.boostAct / (s.boostAct + s.boostRech) : 0;
      s.tapW = u >= 1 ? 1 : u * s.boostE / (1 - u + u * s.boostE) || 0;
    } else s.tapW = 0;
  } else {
    s.shop = Math.max(0, num("shopMult", 0));
    s.sub = ctx.type === "planet" && ctx.key === "Earth" && $("subscription")?.checked ? 9 : 0;
  }
  return s;
}

// ---- Scoring ------------------------------------------------------------------
// pools: [out, outBroadCount, spd, ang, ad, bb, brc]
function makeScorer(s) {
  const angel = A => 1 + s.angelCoef * A;
  if (LIVE) {
    const u = s.adU, E = s.adE, P = s.colProfit, Bs = s.colSpeed, w = s.tapW;
    // One additive output pool: gear (+1 base restoration with a board-wide piece; a
    // business-specific piece alone is a pure multiplier), the collection platinum
    // bonus P, and while the ad boost runs its strength E plus ad gear. An empty pool
    // is x1. Averaged over the ad-boost uptime u, relative to wearing no gear.
    const withGear = (X, o, ob, ad) => (X > 0 || o > 0 ? (ob > 0 ? 1 : 0) + o + X + ad : 1);
    const noGear = X => (X > 0 ? X : 1);
    const base = (1 - u) * noGear(P) + u * noGear(P + E);
    return (o, ob, sp, a, ad, bb) => {
      const outF = ((1 - u) * withGear(P, o, ob, 0) + u * withGear(P + E, o, ob, ad)) / base;
      return outF * ((1 + Bs + sp) / (1 + Bs)) * angel(a) * (1 + w * bb);
    };
  }
  // Legacy: average of T(t) over the ad (u_ad) and booster (u_b) states; T = sum, or 1 if the sum is 0.
  const T0 = s.shop + s.sub;
  const uAd = s.adU, adAdd = 2;
  const avgT = (bb, brc) => {
    let uB = 0, Eb = 0;
    if (s.boostMode === "always") { uB = 1; Eb = s.boostE * (1 + bb); }
    else if (s.boostMode === "cycle") {
      const rech = s.boostRech / (1 + brc);
      uB = s.boostAct + rech > 0 ? s.boostAct / (s.boostAct + rech) : 0;
      Eb = s.boostE * (1 + bb);
    }
    const t = x => (x !== 0 ? x : 1);
    return (1 - uAd) * (1 - uB) * t(T0) + uAd * (1 - uB) * t(T0 + adAdd)
         + (1 - uAd) * uB * t(T0 + Eb) + uAd * uB * t(T0 + adAdd + Eb);
  };
  const T00 = avgT(0, 0);
  return (o, ob, sp, a, ad, bb, brc) => ((avgT(bb, brc) + o) / T00) * (1 + sp) * angel(a);
}

const POOL_INDEX = {out: 0, outg: 0, spd: 2, spdg: 2, ang: 3, ad: 4, bb: 5, brc: 6};
function addTo(pools, p, factor) {
  if (!p) return;
  pools[POOL_INDEX[p.kind]] += p.c * factor;
  if (p.kind === "out") pools[1] += 1;
}
function clothFactor(h, s, p) {
  if (!h || !s || !p || !h.group || h.group !== s.group || h.group !== p.group) return 1;
  return h.setBonus;
}
function poolsOf(six) {
  const pools = [0, 0, 0, 0, 0, 0, 0];
  const f = clothFactor(six[0], six[1], six[2]);
  for (let i = 0; i < 6; i++) addTo(pools, six[i], i < 3 ? f : 1);
  return pools;
}

// cands: [{...piece, c}] all functional. Returns {six, score, pools, factor}.
function search(cands, score) {
  const bySlot = [[], [], [], []];
  for (const c of cands) bySlot[c.slot].push(c);
  // Best piece per kind in each clothing slot.
  const tops = [0, 1, 2].map(sl => {
    const best = new Map();
    for (const c of bySlot[sl]) { const b = best.get(c.kind); if (!b || c.c > b.c) best.set(c.kind, c); }
    return [...best.values(), null];               // empty slot kept for exactness
  });
  const clothCombos = [];
  const pushCombo = (h, s, p) => {
    const pools = [0, 0, 0, 0, 0, 0, 0], f = clothFactor(h, s, p);
    addTo(pools, h, f); addTo(pools, s, f); addTo(pools, p, f);
    clothCombos.push({h, s, p, pools});
  };
  for (const h of tops[0]) for (const s of tops[1]) for (const p of tops[2]) pushCombo(h, s, p);
  // Complete suits.
  const groups = new Map();
  for (const sl of [0, 1, 2]) for (const c of bySlot[sl]) {
    if (!c.group || c.setBonus <= 1) continue;
    if (!groups.has(c.group)) groups.set(c.group, [[], [], []]);
    groups.get(c.group)[sl].push(c);
  }
  for (const [, g] of groups)
    if (g[0].length && g[1].length && g[2].length)
      for (const h of g[0]) for (const s of g[1]) for (const p of g[2]) pushCombo(h, s, p);
  // Badges: top 3 per kind, then every triple.
  const bk = new Map();
  for (const c of bySlot[3]) { if (!bk.has(c.kind)) bk.set(c.kind, []); bk.get(c.kind).push(c); }
  const badges = [];
  for (const [, l] of bk) badges.push(...l.sort((a, b) => b.c - a.c).slice(0, 3));
  const badgeCombos = [];
  const mkB = (...bs) => { const pools = [0, 0, 0, 0, 0, 0, 0]; bs.forEach(b => addTo(pools, b, 1)); return {bs, pools}; };
  const n = badges.length;
  if (n < 3) badgeCombos.push(mkB(...badges));
  else for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++)
    badgeCombos.push(mkB(badges[i], badges[j], badges[k]));
  let best = null, bestScore = -1;
  for (const cc of clothCombos) {
    const P = cc.pools;
    for (const bc of badgeCombos) {
      const Q = bc.pools;
      const v = score(P[0] + Q[0], P[1] + Q[1], P[2] + Q[2], P[3] + Q[3], P[4] + Q[4], P[5] + Q[5], P[6] + Q[6]);
      if (v > bestScore + 1e-12 * bestScore) { bestScore = v; best = {cc, bc}; }
    }
  }
  if (!best) return null;
  const bs = [...best.bc.bs]; while (bs.length < 3) bs.push(null);
  const six = [best.cc.h, best.cc.s, best.cc.p, ...bs];
  return {six, score: bestScore, pools: poolsOf(six), factor: clothFactor(six[0], six[1], six[2])};
}

const evalSix = (six, score) => { const p = poolsOf(six); return score(...p); };

// ---- Candidate building --------------------------------------------------------
function buildCands(s, owned, extra) {
  const out = [];
  for (const p of pieces) {
    if (!functional(p, s.ctx, s.focus)) continue;
    if (s.noPremium && p.premium && s.pool === "all") continue;
    let lvl;
    if (extra && extra.id === p.id) lvl = extra.level;
    else if (s.pool === "owned") { if (!owned.has(p.id)) continue; lvl = owned.get(p.id); }
    else lvl = s.levelMode === "fixed" ? s.level : p.max;
    const c = p.I + (lvl - 1) * p.G;
    if (c <= 0) continue;
    out.push({...p, c, lvl});
  }
  return out;
}

// ---- Rendering ------------------------------------------------------------------
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
function fmtX(v) {
  if (!Number.isFinite(v)) return "∞";
  if (v >= 1e6) return "×" + v.toExponential(3).replace("e+", "e");
  return "×" + v.toLocaleString("en-US", {maximumFractionDigits: v >= 100 ? 1 : 3});
}
function fmtN(v) {
  return v.toLocaleString("en-US", {maximumFractionDigits: Math.abs(v) >= 100 ? 1 : 4});
}
function effectText(p, factor) {
  const c = p.c * factor;
  const k = p.kind;
  // Legacy profit gear adds to the multiplier sum; everything else is a percentage.
  if (!LIVE && (k === "out" || k === "outg")) return `${KIND_LABEL[k]} +${fmtN(c)} multiplier`;
  if (k === "ang") return `${KIND_LABEL[k]} +${fmtN(c * 100)}% per angel`;
  return `${KIND_LABEL[k]} +${fmtN(c * 100)}%`;
}
const iconSrc = id => `../collection/icons/${id}.webp`;

function pieceCard(p, i, factor, s, alts) {
  if (!p) return el("div", {class: "slot empty"}, el("div", {class: "slot-label", text: SLOT_LABEL[i]}),
    el("div", {class: "muted", text: "Nothing useful for this slot"}));
  const img = el("img", {src: iconSrc(p.id), alt: "", loading: "lazy", width: 56, height: 56});
  img.onerror = () => img.remove();
  const f = i < 3 ? factor : 1;
  const lvlNote = p.lvl > p.max ? ` (above max ${p.max}, still scales)` : p.lvl === p.max ? " (max)" : ` of ${p.max}`;
  const card = el("div", {class: "slot"},
    el("div", {class: "slot-label", text: SLOT_LABEL[i]}),
    el("div", {class: "slot-main"}, img,
      el("div", {},
        el("div", {class: "slot-name", text: p.name}),
        el("div", {class: "slot-eff", text: effectText(p, f)}),
        el("div", {class: "muted small", text: `Level ${p.lvl}${lvlNote}`}))));
  if (alts && alts.ties.length)
    card.append(el("div", {class: "small alt", text: "Just as good: " + alts.ties.slice(0, 6).map(a => a.name).join(", ")
      + (alts.ties.length > 6 ? ` and ${alts.ties.length - 6} more` : "")}));
  if (alts && alts.next)
    card.append(el("div", {class: "small muted", text: `Next best: ${alts.next.name} (${fmtPct(alts.next.ratio)})`}));
  return card;
}
const fmtPct = r => (r >= 1 ? "+" : "") + ((r - 1) * 100).toFixed(r > 0.999 && r < 1 ? 2 : 1) + "%";

function alternatives(best, cands, score) {
  const res = [];
  const ids = new Set(best.six.filter(Boolean).map(p => p.id));
  for (let i = 0; i < 6; i++) {
    const cur = best.six[i];
    const slotType = i < 3 ? i : 3;
    const ties = [], seen = new Set(); let next = null;
    for (const c of cands) {
      if (c.slot !== slotType || (cur && c.id === cur.id) || ids.has(c.id) || seen.has(c.name)) continue;
      const six = best.six.slice(); six[i] = c;
      const ratio = evalSix(six, score) / best.score;
      if (Math.abs(ratio - 1) < 1e-9) { ties.push(c); seen.add(c.name); }
      else if (!next || ratio > next.ratio) next = {name: c.name, ratio};
    }
    res.push({ties, next});
  }
  return res;
}

function poolRows(best, s) {
  const [o, , sp, a, ad, bb, brc] = best.pools;
  const rows = [];
  if (LIVE) {
    const shares = [s.colProfit ? "the collection bonus (+2,500%)" : "", s.adU > 0 ? `the Flex Credit boost (×${fmtN(s.adE)}${ad ? ` + ${fmtN(ad * 100)}% from Flex Credit gear` : ""})` : ""].filter(Boolean);
    rows.push(["Profit gear", "+" + fmtN(o * 100) + "%", shares.length ? "shares one pool with " + shares.join(" and ") : `×${fmtN(1 + o)}`]);
    if (ad || s.adU > 0) rows.push(["Flex Credit gear", "+" + fmtN(ad * 100) + "%", s.adU > 0 ? `counts while the boost runs (${fmtN(s.adU * 100)}% of the time)` : "not counted: no Flex Credit boost"]);
    rows.push(["Speed gear", "+" + fmtN(sp * 100) + "%", `×${fmtN((1 + s.colSpeed + sp) / (1 + s.colSpeed))}`
      + (s.colSpeed ? " (adds to the collection's ×6 speed)" : "")]);
    rows.push(["Angel gear", "+" + fmtN(a * 100) + "% per angel", s.angelCoef > 0 ? `×${fmtN(1 + s.angelCoef * a)}` : "not counted"]);
    if (bb || s.tapW > 0) rows.push(["Tap booster gear", "+" + fmtN(bb * 100) + "%", s.tapW > 0 ? `×${fmtN(1 + s.tapW * bb)} on average` : "not counted: no booster"]);
  } else {
    rows.push(["Profit gear", "+" + fmtN(o), "added to your profit multiplier sum"]);
    rows.push(["Speed gear", "+" + fmtN(sp * 100) + "%", `×${fmtN(1 + sp)}`]);
    rows.push(["Angel gear", "+" + fmtN(a * 100) + "% per angel", s.angelCoef > 0 ? `×${fmtN(1 + s.angelCoef * a)}` : "not counted"]);
    if (bb || brc || s.boostMode !== "none")
      rows.push(["Booster gear", `+${fmtN(bb * 100)}% effect, +${fmtN(brc * 100)}% recharge`, s.boostMode === "none" ? "not counted: no booster" : ""]);
  }
  if (best.factor > 1) rows.push(["Suit bonus", "×" + fmtN(best.factor), "full suit worn: each piece's effect is multiplied"]);
  return rows;
}

// ---- Main --------------------------------------------------------------------
let owned = new Map();

function run() {
  const s = readSettings();
  saveForm();
  syncVisibility(s);
  const out = $("results");
  out.replaceChildren();
  const score = makeScorer(s);
  const cands = buildCands(s, owned);
  if (s.pool === "owned" && owned.size === 0) {
    out.append(el("p", {class: "warn"}, "Your collection is empty. Mark what you own in the ",
      el("a", {href: "../collection/", text: "collection tracker"}), " first (it's saved in this browser), or switch to “All gear”."));
    return;
  }
  const best = search(cands, score);
  if (!best || !best.six.some(Boolean)) {
    out.append(el("p", {class: "warn", text: LIVE && s.ctx.type === "pvp"
      ? "No equipment works in PvP events: the game switches off the general inventory there, and these events have no gear of their own."
      : "None of the selected gear has an effect here."}));
    return;
  }
  const alts = alternatives(best, cands, score);
  out.append(el("div", {class: "total"},
    el("div", {class: "muted", text: "Best loadout: total boost from gear"}),
    el("div", {class: "big", text: fmtX(best.score)}),
    el("div", {class: "muted small", text: "Compared with wearing nothing useful. This is on top of everything else (upgrades, managers, angels)."})));
  const grid = el("div", {class: "slots"});
  best.six.forEach((p, i) => grid.append(pieceCard(p, i, best.factor, s, alts[i])));
  out.append(grid);
  const tbl = el("table", {class: "pools"});
  for (const [a, b, c] of poolRows(best, s)) tbl.append(el("tr", {}, el("th", {text: a}), el("td", {text: b}), el("td", {class: "muted", text: c})));
  out.append(el("h3", {text: "How it adds up"}), tbl);

  if (s.pool === "owned") upgrades(s, cands, best, score, out);
}

// Which piece you don't own would help most (added at level 1)? Exact: a new
// piece can only matter if it beats the current best of its kind in its slot
// (top 3 for badges) or completes a suit, so everything else is skipped.
function upgrades(s, ownedCands, best, score, out) {
  const all = buildCands({...s, pool: "all", levelMode: "fixed", level: 1}, owned);
  const have = new Set(ownedCands.map(c => c.id));
  const gains = [];
  for (const c of all) {
    if (have.has(c.id)) continue;
    const r = search([...ownedCands, c], score);
    if (!r) continue;
    const g = r.score / best.score;
    if (g > 1 + 1e-9) gains.push({c, g});
  }
  gains.sort((a, b) => b.g - a.g);
  out.append(el("h3", {text: "Best pieces to get next"}));
  out.append(el("p", {class: "muted small", text: "Pieces you don't have yet, each added at level 1, ranked by how much they would raise your best loadout here."}));
  if (!gains.length) { out.append(el("p", {text: "Nothing you're missing would improve this loadout."})); return; }
  const list = el("ol", {class: "next"});
  for (const {c, g} of gains.slice(0, 12)) {
    const img = el("img", {src: iconSrc(c.id), alt: "", loading: "lazy", width: 28, height: 28});
    img.onerror = () => img.remove();
    list.append(el("li", {}, img, el("span", {class: "slot-name", text: c.name}),
      el("span", {class: "muted small", text: ` ${SLOTS[c.slot]} · ${effectText(c, 1)}${c.premium ? " · premium only" : ""}`}),
      el("span", {class: "gain", text: fmtPct(g)})));
  }
  out.append(list);
}

// ---- Form setup ---------------------------------------------------------------
function fillContexts() {
  const sel = $("ctx");
  const add = (label, opts) => {
    const og = el("optgroup", {label});
    for (const [v, t] of opts) og.append(el("option", {value: v, text: t}));
    sel.append(og);
  };
  if (LIVE) {
    add("Planets", LIVE_PLANETS.map(([k, n]) => ["planet:" + k, n]));
    add("Events", [["anyevent:", "Any event (gear that works in every event)"],
      ...LIVE_EVENTS.map(([k, n]) => ["event:" + k, n]).sort((a, b) => a[1].localeCompare(b[1]))]);
    add("PvP events", LIVE_PVP.map(([k, n]) => ["pvp:" + k, n]));
  } else {
    add("Planets", LEGACY_PLANETS.map(p => ["planet:" + p, p]));
    const evs = new Set();
    for (const p of pieces) {
      const k = p.loc.split(":")[0];
      if (k && !LEGACY_PLANETS.includes(k) && k !== "AllEvents" && k !== "AllPlanets") evs.add(k);
    }
    const name = k => LEGACY_EVENT_NAMES[k] || eventNames.get(k) || k;
    add("Events", [["anyevent:", "Any event (gear that works in every event)"],
      ...[...evs].map(k => ["event:" + k, name(k)]).sort((a, b) => a[1].localeCompare(b[1]))]);
  }
}

function fillFocus(s) {
  const sel = $("focus"), keep = sel.value;
  sel.replaceChildren(el("option", {value: "", text: "All businesses (whole board)"}));
  const keys = new Set();
  for (const p of pieces) {
    if (!p.business) continue;
    if (LIVE) { if (s.ctx.key && p.business.startsWith(s.ctx.key + ".")) keys.add(p.business); }
    else if (p.business.split(":")[0] === s.ctx.key) keys.add(p.business);
  }
  [...keys].sort((a, b) => businessNames.get(a).localeCompare(businessNames.get(b)))
    .forEach(k => sel.append(el("option", {value: k, text: businessNames.get(k)})));
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : "";
  $("focusRow").hidden = keys.size === 0;
}

let lastCtx = null;
function syncVisibility(s) {
  const ctxKey = val("ctx");
  if (ctxKey !== lastCtx) {
    lastCtx = ctxKey;
    fillFocus(s);
    s.focus = val("focus") || "";
    // Pre-fill this board's booster from the wiki table (not while restoring saved settings).
    const def = boosterFor(s.ctx.key);
    if (def && !def.none && !restoring) {
      $("boostMode").value = "cycle";
      $("boostE").value = def.e; $("boostAct").value = def.act; $("boostRech").value = def.rech;
    } else if (!restoring) $("boostMode").value = "none";
    let note;
    if (def && def.none) note = def.none;
    else if (def) note = `${def.name ? `“${def.name}”: ` : ""}×${def.e} for ${def.act} s, refills in ${def.rech / 3600} h`
      + (def.assumed ? " (the wiki gives no refill time, 4 h assumed)" : "")
      + (def.actAssumed ? " (the wiki gives no duration, 30 s assumed)" : "")
      + (def.src === "game" ? ". Values from the game's own config." : ". Values from the wiki.")
      + " Tapping the icon keeps it running, so pick “Always on” if you keep tapping.";
    else note = "No data for this board. Only pick a booster if yours has one.";
    $("boostKnown").textContent = note;
  }
  if ($("colKnown")) {
    let note;
    if (!colTiers) note = "No cards in the Connections tracker yet, so “From my Connections” counts as no tier. Import your save (button at the top right) or enter your cards in the";
    else if (!colTiers.has(s.ctx.key)) note = "This board has no Connections page, so “From my Connections” counts as no tier. Open the";
    else note = `Your Connections: ${TIER_WORD[colTiers.get(s.ctx.key)]} on this board. Change cards in the`;
    $("colKnown").replaceChildren(note + " ", el("a", {href: "../connections/", text: "Connections tracker"}), ".");
  }
  $("levelRow").hidden = val("pool") !== "all";
  $("levelN").hidden = val("levelMode") !== "fixed";
  if ($("premiumRow")) $("premiumRow").hidden = val("pool") !== "all";
  $("angelCountWrap").hidden = val("angelMode") !== "count";
  $("angelPctWrap").hidden = val("angelMode") === "none";
  $("adCustom").hidden = val("adMode") !== "custom";
  if ($("adEffectWrap")) {
    $("adEffectWrap").hidden = val("adMode") === "none";
    $("adUpgradesWrap").hidden = s.ctx.type !== "planet";
    $("adStrength").textContent = `Your Flex Credit boost here: ×${s.adE}.`;
  }
  $("boostCustom").hidden = val("boostMode") === "none" || (LIVE && val("boostMode") === "always");
  if ($("subRow")) $("subRow").hidden = !(s.ctx.type === "planet" && s.ctx.key === "Earth");
  const n = owned.size;
  $("ownedCount").textContent = n ? `${n} piece${n === 1 ? "" : "s"} in your collection` : "Your collection is empty";
}

const FORM_KEY = LIVE ? "adcap_gearopt" : "adcap_legacy_gearopt";
const FORM_IDS = ["ctx", "focus", "pool", "levelMode", "levelN", "noPremium", "angelMode", "angelCount", "angelPct",
  "adMode", "adUptime", "adUpgrades", "colTier", "boostMode", "boostE", "boostAct", "boostRech", "shopMult", "subscription"];
let restoring = false;
function saveForm() {
  const o = {};
  for (const id of FORM_IDS) { const e = $(id); if (e) o[id] = e.type === "checkbox" ? e.checked : e.value; }
  try { localStorage.setItem(FORM_KEY, JSON.stringify(o)); } catch (_) { /* private mode */ }
}
function restoreForm() {
  let o = null;
  try { o = JSON.parse(localStorage.getItem(FORM_KEY) || "null"); } catch (_) { o = null; }
  if (!o) return;
  restoring = true;
  for (const id of FORM_IDS) {
    const e = $(id); if (!e || !(id in o)) continue;
    if (e.type === "checkbox") e.checked = !!o[id];
    else if (e.tagName === "SELECT" && ![...e.options].some(x => x.value === o[id])) continue;
    else e.value = o[id];
  }
}

async function init() {
  try {
    const res = await fetch("../equipment/equipment.csv");
    if (!res.ok) throw new Error(`equipment.csv: HTTP ${res.status}`);
    loadPieces(await res.text());
  } catch (e) {
    $("results").replaceChildren(el("p", {class: "warn", text: "Could not load the equipment data: " + e.message}));
    return;
  }
  owned = readOwned();
  if (LIVE) {
    try {
      const r = await fetch("../connections/connections.csv");
      if (r.ok) { loadConnCards(await r.text()); colTiers = readColTiers(); }
    } catch (_) { colTiers = null; }
  }
  fillContexts();
  $("pool").value = owned.size ? "owned" : "all";
  restoreForm();
  syncVisibility(readSettings());
  const focusSaved = (() => { try { return JSON.parse(localStorage.getItem(FORM_KEY) || "{}").focus; } catch (_) { return ""; } })();
  if (focusSaved && [...$("focus").options].some(o => o.value === focusSaved)) $("focus").value = focusSaved;
  restoring = false;
  $("form").addEventListener("input", run);
  $("form").addEventListener("change", run);
  $("form").addEventListener("submit", e => e.preventDefault());
  if (window.AdCapSave) AdCapSave.onImport(onImported);
  // The trackers may have changed in another tab: re-read their cookies on return.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    owned = readOwned();
    if (LIVE) colTiers = readColTiers();
    run();
  });
  run();
}

// ---- Save import: the Save button at the top right (adcap-save.js) fills the
// tracker cookies; pick them up and switch to "my collection" / "from my Connections".
function onImported() {
  owned = readOwned();
  if (LIVE) colTiers = readColTiers();
  if (owned.size) $("pool").value = "owned";
  if (LIVE && colTiers && $("colTier")) $("colTier").value = "auto";
  run();
}
init();
})();
