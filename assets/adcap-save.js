/* Save import for the AdCap pages: one place that reads the PC save, fills the tracker
 * cookies, and shows a "Save" button at the top right of every page.
 *
 * Include it with the game version:
 *   <script src="../../assets/adcap-save.js" data-version="live"></script>   (under /AdCap/)
 *   <script src="../../assets/adcap-save.js" data-version="legacy"></script> (under /AdCap-legacy/)
 * Pages that show tracker data re-read their cookies on AdCapSave.onImport(fn).
 *
 * Current game ("live"): PlayerPrefs = the Windows registry, key
 * HKCU\Software\Hyper Hippo Productions Ltd.\AdCap!. A regedit / `reg export` file
 * (UTF-16) or Proton's user.reg (UTF-8) holds "save.shared.data_h<hash>"=hex:…
 * (continued on indented lines). Its bytes are JSON {saveKey, saveVersion,
 * serializedGameData}; serializedGameData is base64 + zlib of {Version, Blocks:[{Key,
 * SerializedData}]}, each block base64 + zlib JSON again. Used blocks:
 *   "Inventory":    InventoryItemSaveDatas[{DefinitionID, ItemQuantityMantissa,
 *                   ItemQuantityExponent}]: equipment (quantity = level, DefinitionID =
 *                   the CSV's inventory_item_id) and Connections cards
 *                   (inventory.connection.<page>.<card>, quantity = copies)
 *   "Collectables": PageSaveDatas[{PageID, milestoneAwardIDs, milestoneAwardFlags}]
 *
 * Legacy client 7.4.4: Unity PlayerPrefs "PlayerData_Global" (PlayerData.Save):
 *  - Linux / Steam Deck (native build): XML file ~/.config/unity3d/Hyper Hippo
 *    Productions Ltd_/AdCap!/prefs, <pref name="PlayerData_Global" type="string">BASE64</pref>
 *  - Windows and Proton: the same registry key, "PlayerData_Global_h<hash>"=hex:…
 * The string is "." + base64(LZF(json)) + "|" + salted md5. The JSON is
 * {"playerData": {…}}: every owned item is a key named after its ItemId (the CSV's id)
 * with its count (= level) as a string.
 *
 * Tracker cookies: "<prefix>0", "<prefix>1", … (chunks of 3600 chars) on the
 * version's path. Value: "1" (format version) + 7-char entries: 5-char base-36 FNV
 * hash of an id + 2 base-36 chars (a level / copy count, or "00" = claimed milestone).
 * Import info (time, file, counts, a signature of what was written) is kept in the
 * cookie "adcap_save_meta" / "adcap_legacy_save_meta".
 */
"use strict";
window.AdCapSave = (() => {
  const SCRIPT = document.currentScript;
  const ROOT = new URL("../", SCRIPT ? SCRIPT.src : location.href).href;   // site root
  const VERSION = (SCRIPT && SCRIPT.dataset.version) || "live";
  const CFG = {
    live: {path: "/AdCap/", meta: "adcap_save_meta", collection: "adcap_collection_",
           connections: "adcap_connections_", base: "AdCap/"},
    legacy: {path: "/AdCap-legacy/", meta: "adcap_legacy_save_meta", collection: "adcap_legacy_collection_",
             base: "AdCap-legacy/"},
  }[VERSION];
  const CHUNK = 3600, MAX_AGE = 400 * 24 * 3600, LIMIT = 999;
  const TYPES = new Set(["head", "shirt", "pants", "badge"]);   // collectable equipment rows
  class SaveError extends Error {}                  // messages meant for the user

  // ---- Cookies --------------------------------------------------------------
  function hashKey(id) {                            // FNV-1a 32-bit, mod 36^5
    let h = 0x811c9dc5;
    for (const b of new TextEncoder().encode(id)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    return (h % 60466176).toString(36).padStart(5, "0");
  }
  const entry = (id, n) => hashKey(id) + Math.min(Math.max(n, 0), LIMIT).toString(36).padStart(2, "0");
  function cookieJar() {
    const jar = {};
    for (const part of document.cookie.split(";")) {
      const i = part.indexOf("=");
      if (i > 0) jar[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return jar;
  }
  function readCookie(prefix) {
    const jar = cookieJar();
    let s = "";
    for (let n = 0; (prefix + n) in jar; n++) s += jar[prefix + n];
    return s;
  }
  function writeCookie(prefix, s, path = CFG.path) {
    const jar = cookieJar(), secure = location.protocol === "https:" ? "; Secure" : "";
    const attrs = `; Path=${path}; Max-Age=${MAX_AGE}; SameSite=Lax${secure}`;
    let n = 0;
    for (let i = 0; i < s.length; i += CHUNK) document.cookie = `${prefix}${n++}=${s.slice(i, i + CHUNK)}${attrs}`;
    for (const name in jar)                         // drop chunks left over from a longer value
      if (name.startsWith(prefix) && +name.slice(prefix.length) >= n)
        document.cookie = `${name}=; Path=${path}; Max-Age=0${secure}`;
  }
  function readMeta() {
    try { return JSON.parse(decodeURIComponent(cookieJar()[CFG.meta] || "")); } catch (_) { return null; }
  }
  function writeMeta(m) {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${CFG.meta}=${encodeURIComponent(JSON.stringify(m))}; Path=${CFG.path}; Max-Age=${MAX_AGE}; SameSite=Lax${secure}`;
  }
  // What the trackers hold now, to tell whether they were edited since the import.
  const trackerCookies = () => [CFG.collection, CFG.connections].filter(Boolean).map(readCookie);
  const sorted = s => (s.slice(1).match(/.{7}/g) || []).sort().join("");   // pages may re-save in another order
  const signature = () => hashKey(trackerCookies().map(sorted).join("|"));
  const trackersHaveData = () => trackerCookies().some(s => s.length > 1);

  // ---- Parsing --------------------------------------------------------------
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
  async function csvObjects(rel) {
    const res = await fetch(ROOT + rel);
    if (!res.ok) throw new Error(`${rel}: HTTP ${res.status}`);
    const [head, ...rows] = parseCSV(await res.text());
    return rows.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] || ""])));
  }
  async function fileText(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const utf16 = buf[0] === 0xFF && buf[1] === 0xFE;
    return new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(buf);
  }
  const regBytes = hex => {
    const bytes = Uint8Array.from(hex.split(",").filter(Boolean), h => parseInt(h, 16));
    let end = bytes.length;
    while (end && bytes[end - 1] === 0) end--;      // trailing NUL(s)
    return bytes.subarray(0, end);
  };
  const b64bytes = s => Uint8Array.from(atob(s.replace(/\s+/g, "")), c => c.charCodeAt(0));
  async function inflateJSON(b64) {
    const stream = new Blob([b64bytes(b64)]).stream().pipeThrough(new DecompressionStream("deflate"));
    return JSON.parse(await new Response(stream).text());
  }

  /** Current game. Returns {inventory: Map(DefinitionID -> quantity), claimed: Set(milestone ids)}. */
  async function readLive(text) {
    const m = text.replace(/\\\r?\n[ \t]*/g, "").match(/"save\.shared\.data_h\d+"=hex(?:\(\d+\))?:([0-9a-fA-F,]*)/);
    if (!m) {
      if (/PlayerData_Global/.test(text))
        throw new SaveError("This is a save from the legacy version of the game. Use the legacy pages for it.");
      throw new SaveError("No AdVenture Capitalist save found in this file. Check that it's the export of the AdCap! registry key (or Proton's user.reg).");
    }
    const outer = JSON.parse(new TextDecoder().decode(regBytes(m[1])));
    const game = await inflateJSON(outer.serializedGameData);
    const block = key => (game.Blocks || []).find(b => b.Key === key);
    const invBlock = block("Inventory");
    if (!invBlock) throw new SaveError("The save has no inventory section.");
    const inventory = new Map();
    for (const e of (await inflateJSON(invBlock.SerializedData)).InventoryItemSaveDatas || [])
      inventory.set(e.DefinitionID, Math.round((+e.ItemQuantityMantissa || 0) * 10 ** (+e.ItemQuantityExponent || 0)));
    const claimed = new Set();
    const colBlock = block("Collectables");
    if (colBlock)
      for (const pd of (await inflateJSON(colBlock.SerializedData)).PageSaveDatas || [])
        (pd.milestoneAwardIDs || []).forEach((id, i) => { if (pd.milestoneAwardFlags?.[i]) claimed.add(id); });
    return {inventory, claimed};
  }

  function lzf(src) {                               // LibLZF decompress (the client's CLZF2)
    const out = [];
    for (let i = 0; i < src.length;) {
      const c = src[i++];
      if (c < 32) { for (let n = 0; n <= c; n++) out.push(src[i++]); continue; }
      let len = c >> 5;
      if (len === 7) len += src[i++];
      let ref = out.length - ((c & 0x1f) << 8) - src[i++] - 1;
      if (ref < 0) throw new Error("bad LZF back-reference");
      for (let n = 0; n < len + 2; n++) out.push(out[ref++]);
    }
    return new Uint8Array(out);
  }
  /** Legacy game. Returns the playerData object (item id -> count as a string, …). */
  function readLegacy(text) {
    let s;
    const xml = text.match(/<pref\s+name="PlayerData_Global"\s+type="string">([^<]*)<\/pref>/);
    const reg = !xml && text.replace(/\\\r?\n[ \t]*/g, "").match(/"PlayerData_Global_h\d+"=hex(?:\(\d+\))?:([0-9a-fA-F,]*)/);
    if (xml) s = new TextDecoder().decode(b64bytes(xml[1]));
    else if (reg) s = new TextDecoder().decode(regBytes(reg[1]));
    else if (/save\.shared\.data_h\d+/.test(text))
      throw new SaveError("This is a save from the current version of the game, not the legacy one. Use the main AdCap pages for it.");
    else throw new SaveError("No legacy AdVenture Capitalist save found in this file. Check that it's the legacy game's prefs file, or an export of the AdCap! registry key.");
    const m = s.match(/^\.([A-Za-z0-9+/=]+)\|/);
    const json = m ? new TextDecoder().decode(lzf(b64bytes(m[1]))) : s;   // very old saves are plain JSON
    return JSON.parse(json).playerData || {};
  }

  // ---- Import: save -> tracker cookies --------------------------------------
  // Returns {meta} on success, null when the user cancelled. Throws on errors.
  async function importFile(file) {
    const text = await fileText(file);
    const writes = [];                              // [cookie prefix, value]
    const meta = {at: Date.now(), file: file.name};
    if (VERSION === "live") {
      const {inventory, claimed} = await readLive(text);
      const [equip, cards] = await Promise.all([csvObjects("AdCap/equipment/equipment.csv"),
                                                csvObjects("AdCap/connections/connections.csv")]);
      const gear = equip.filter(r => TYPES.has(r.type));
      if (!gear.some(r => inventory.has(r.inventory_item_id))) throw new SaveError("The save doesn't list any equipment.");
      const ownedGear = gear.filter(r => inventory.get(r.inventory_item_id) > 0);
      const ownedCards = cards.filter(c => inventory.get(c.inventory_id) > 0);
      const miles = [...claimed].filter(id => /^cppr\./.test(id));
      writes.push([CFG.collection, "1" + ownedGear.map(r => entry(r.id, inventory.get(r.inventory_item_id))).join("")]);
      writes.push([CFG.connections, "1" + ownedCards.map(c => entry(c.id, inventory.get(c.inventory_id))).join("")
                                        + miles.map(id => hashKey(id) + "00").join("")]);
      Object.assign(meta, {gear: ownedGear.length, gearOf: gear.length, cards: ownedCards.length,
                           cardsOf: cards.length, copies: ownedCards.reduce((s, c) => s + inventory.get(c.inventory_id), 0),
                           miles: miles.length});
    } else {
      const data = readLegacy(text);
      const gear = (await csvObjects("AdCap-legacy/equipment/equipment.csv")).filter(r => TYPES.has(r.type));
      if (!gear.some(r => r.id in data)) throw new SaveError("The save doesn't list any equipment.");
      const ownedGear = gear.filter(r => (parseInt(data[r.id], 10) || 0) > 0);
      writes.push([CFG.collection, "1" + ownedGear.map(r => entry(r.id, parseInt(data[r.id], 10))).join("")]);
      Object.assign(meta, {gear: ownedGear.length, gearOf: gear.length});
    }
    const old = readMeta();
    if (trackersHaveData() && (!old || old.sig !== signature()) &&
        !confirm(`Your save has ${summary(meta)}.\n\nThe trackers in this browser hold marks that didn't come from your last import. Replace them with the save?`))
      return null;
    for (const [prefix, value] of writes) writeCookie(prefix, value);
    meta.sig = signature();
    writeMeta(meta);
    window.dispatchEvent(new CustomEvent("adcap-save-imported", {detail: meta}));
    return {meta};
  }
  function summary(m) {
    const parts = [`${m.gear} of ${m.gearOf} gear pieces`];
    if (m.cardsOf) parts.push(`${m.cards} of ${m.cardsOf} Connections cards (${m.copies} copies)`);
    if (m.miles) parts.push(`${m.miles} milestones claimed`);
    return parts.join(", ");
  }
  function errorText(err) {
    if (err instanceof SaveError) return err.message;
    console.error(err);
    return "Couldn't read the save in this file; it may be damaged or from an unsupported game version.";
  }

  // ---- The "Save" widget ----------------------------------------------------
  const CSS = `
  .as-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-bottom: 18px; }
  .as-row > .crumbs { margin-bottom: 0 !important; }
  .as-pill { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 8px; cursor: pointer;
    font: 500 .86rem/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fg, #1b1b1f);
    background: var(--card, #fff); border: 1px solid var(--line, #d9dbe0); border-radius: 999px; padding: 6px 12px 6px 10px; }
  .as-pill { margin-left: auto; }
  .as-overlay[hidden] { display: none; }
  .as-pill:hover { border-color: var(--accent, #2a5bd7); }
  .as-pill:focus-visible { outline: 2px solid var(--accent, #2a5bd7); outline-offset: 2px; }
  .as-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted, #888); flex: none; }
  .as-pill.ok .as-dot { background: #2e9e5b; }
  .as-pill.edited .as-dot { background: #c77d12; }
  .as-pill .as-sub { color: var(--muted, #5f6368); font-weight: 400; }
  dialog.as-dlg { width: min(640px, calc(100vw - 24px)); max-height: calc(100vh - 48px); padding: 0; color: var(--fg, #1b1b1f);
    background: var(--bg, #fafafa); border: 1px solid var(--line, #d9dbe0); border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.3);
    font: 15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  dialog.as-dlg::backdrop { background: rgba(0,0,0,.45); }
  .as-dlg .as-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 14px 18px 0; }
  .as-dlg h2 { margin: 0; font-size: 1.15rem; }
  .as-dlg .as-x { all: unset; cursor: pointer; font-size: 1.4rem; line-height: 1; padding: 2px 8px; border-radius: 6px; color: var(--muted, #5f6368); }
  .as-dlg .as-x:hover, .as-dlg .as-x:focus-visible { color: var(--fg, #000); outline: 1px solid var(--line, #ccc); }
  .as-dlg .as-body { padding: 8px 18px 18px; }
  .as-status { margin: 8px 0 12px; padding: 10px 12px; border-radius: 8px; background: var(--card, #fff); border: 1px solid var(--line, #d9dbe0); }
  .as-status b { font-weight: 600; }
  .as-status .as-muted, .as-dlg .note { color: var(--muted, #5f6368); }
  .as-status .as-warn { color: #c77d12; }
  .as-drop { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 14px; border: 2px dashed var(--line, #d9dbe0); border-radius: 10px; }
  .as-drop.drag { border-color: var(--accent, #2a5bd7); background: color-mix(in srgb, var(--accent, #2a5bd7) 8%, transparent); }
  .as-file { display: inline-block; cursor: pointer; font-weight: 600; color: #fff; background: var(--accent, #2a5bd7); border-radius: 6px; padding: 7px 14px; }
  .as-file:hover { filter: brightness(1.1); }
  .as-file:focus-within { outline: 2px solid var(--accent, #2a5bd7); outline-offset: 2px; }
  .as-file input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .as-msg { font-size: .9rem; color: var(--muted, #5f6368); }
  .as-msg.ok { color: #2e9e5b; } .as-msg.err { color: #c0392b; }
  .as-dlg details { margin-top: 14px; font-size: .92rem; }
  .as-dlg summary { cursor: pointer; color: var(--accent, #2a5bd7); }
  .as-dlg h3 { font-size: .98rem; margin: 14px 0 4px; }
  .as-dlg ol { margin: 4px 0; padding-left: 22px; } .as-dlg li { margin: 3px 0; }
  .as-dlg code { font: .86em ui-monospace, monospace; background: color-mix(in srgb, var(--fg, #000) 8%, transparent); padding: 1px 4px; border-radius: 4px; overflow-wrap: anywhere; }
  .as-dlg pre { margin: 0; padding: 8px 10px; overflow-x: auto; border-radius: 6px; flex: 1; min-width: 0;
    background: color-mix(in srgb, var(--fg, #000) 8%, transparent); font: .84rem/1.4 ui-monospace, monospace; }
  .as-dlg .as-cmd { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
  .as-dlg .as-cmd button, .as-dlg .as-btn { font: inherit; font-size: .8rem; padding: 4px 10px; cursor: pointer; color: var(--fg, #000);
    background: var(--card, #fff); border: 1px solid var(--line, #ccc); border-radius: 6px; flex: none; }
  .as-fills { margin: 12px 0 0; font-size: .88rem; color: var(--muted, #5f6368); }
  .as-overlay { position: fixed; inset: 0; z-index: 1000; display: grid; place-content: center; pointer-events: none;
    background: color-mix(in srgb, var(--accent, #2a5bd7) 18%, rgba(0,0,0,.35)); color: #fff; font: 600 1.4rem system-ui, sans-serif;
    text-shadow: 0 1px 4px rgba(0,0,0,.5); }
  `;
  const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  function ago(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    const d = Math.floor(s / 86400);
    return d === 1 ? "yesterday" : d < 30 ? `${d} days ago` : new Date(t).toLocaleDateString();
  }
  const when = t => new Date(t).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"});
  const FILLS = VERSION === "live"
    ? ["Fills in the ", ["collection tracker", "AdCap/collection/"], " (gear levels) and the ",
       ["Connections tracker", "AdCap/connections/"], " (card copies, claimed milestones). The ",
       ["gear optimizer", "AdCap/optimizer/"], " uses both."]
    : ["Fills in the ", ["legacy collection tracker", "AdCap-legacy/collection/"], " (gear levels), which the ",
       ["legacy gear optimizer", "AdCap-legacy/optimizer/"], " uses."];

  function mount() {
    document.head.append(h("style", {textContent: CSS}));
    const pill = h("button", {type: "button", className: "as-pill"});
    const crumbs = document.querySelector(".crumbs");
    const row = h("div", {className: "as-row"});
    if (crumbs) { crumbs.replaceWith(row); row.append(crumbs, pill); }
    else { (document.querySelector(".page") || document.body).prepend(row); row.append(h("span"), pill); }

    const status = h("div", {className: "as-status", role: "status"});
    const msg = h("span", {className: "as-msg", role: "status", ariaLive: "polite"}, "or drop the file here, or anywhere on the page.");
    const input = h("input", {type: "file", accept: VERSION === "live" ? ".reg" : ""});
    const drop = h("div", {className: "as-drop"}, h("label", {className: "as-file"}, "Import save file…", input), msg);
    const help = h("div");
    const details = h("details", {}, h("summary", {}, "Where do I find my save file?"), help);
    const close = h("button", {type: "button", className: "as-x", ariaLabel: "Close", textContent: "×"});
    const dlg = h("dialog", {className: "as-dlg", ariaLabel: "Your save file"},
      h("div", {className: "as-head"}, h("h2", {textContent: VERSION === "live" ? "Your save file" : "Your save file (legacy version)"}), close),
      h("div", {className: "as-body"}, status, drop,
        h("p", {className: "as-fills"}, ...FILLS.map(x => typeof x === "string" ? x : h("a", {href: ROOT + x[1], textContent: x[0]})),
          " The file is read right here in your browser and never uploaded anywhere."),
        details));
    document.body.append(dlg);

    function paint() {
      const m = readMeta(), edited = m && m.sig !== signature();
      pill.className = "as-pill" + (m ? edited ? " edited" : " ok" : "");
      pill.replaceChildren(h("span", {className: "as-dot", ariaHidden: "true"}),
        m ? h("span", {}, "Save imported ", h("span", {className: "as-sub", textContent: ago(m.at) + (edited ? ", changed since" : "")}))
          : h("span", {}, "Import your save"));
      pill.title = m ? `Imported ${when(m.at)} from ${m.file}${edited ? "; changed by hand since" : ""}. Click to import again.`
        : "Import your PC save file to fill in the trackers.";
      status.replaceChildren(...(m ? [
        h("b", {textContent: `Last imported ${ago(m.at)}`}), ` (${when(m.at)}) from `, h("code", {textContent: m.file}), ":",
        h("br"), summary(m) + ".",
        ...(edited ? [h("br"), h("span", {className: "as-warn", textContent: "The trackers have been changed by hand since then."})] : []),
      ] : [h("span", {className: "as-muted", textContent: "No save imported in this browser yet. Close the game first, then import its save file: it writes the latest progress when it exits."})]));
    }
    async function run(file) {
      if (!dlg.open) dlg.showModal();
      msg.className = "as-msg"; msg.textContent = `Reading ${file.name}…`;
      try {
        const r = await importFile(file);
        if (!r) { msg.textContent = "Import cancelled; nothing changed."; return; }
        msg.className = "as-msg ok"; msg.textContent = `Imported ${file.name}.`;
      } catch (err) {
        msg.className = "as-msg err"; msg.textContent = errorText(err);
      }
      paint();
    }
    let helpLoaded = false;
    async function loadHelp() {
      if (helpLoaded) return;
      helpLoaded = true;
      try {
        const res = await fetch(`${ROOT}assets/save-help/${VERSION}.html`);
        if (!res.ok) throw new Error(res.status);
        help.innerHTML = await res.text();           // our own static file
        for (const pre of help.querySelectorAll("pre")) {
          const btn = h("button", {type: "button", textContent: "Copy", ariaLabel: "Copy command"});
          btn.addEventListener("click", async () => {
            try { await navigator.clipboard.writeText(pre.textContent); btn.textContent = "Copied ✓"; }
            catch { getSelection().selectAllChildren(pre); btn.textContent = "Press Ctrl+C"; }
            setTimeout(() => btn.textContent = "Copy", 1800);
          });
          const wrap = h("div", {className: "as-cmd"});
          pre.replaceWith(wrap); wrap.append(pre, btn);
        }
      } catch (_) {
        helpLoaded = false;
        help.textContent = "Couldn't load the instructions.";
      }
    }
    pill.addEventListener("click", () => { paint(); dlg.showModal(); if (!readMeta()) { details.open = true; loadHelp(); } });
    details.addEventListener("toggle", () => { if (details.open) loadHelp(); });
    close.addEventListener("click", () => dlg.close());
    dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });     // click on the backdrop
    input.addEventListener("change", () => { const f = input.files[0]; if (f) run(f); input.value = ""; });
    drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("drag"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("drag"));

    // Drop a file anywhere on the page.
    const overlay = h("div", {className: "as-overlay", hidden: true, textContent: "Drop your save file to import it"});
    document.body.append(overlay);
    let depth = 0;
    const hasFiles = e => [...(e.dataTransfer?.types || [])].includes("Files");
    window.addEventListener("dragenter", e => { if (hasFiles(e)) { depth++; if (!dlg.open) overlay.hidden = false; } });
    window.addEventListener("dragleave", e => { if (hasFiles(e) && --depth <= 0) { depth = 0; overlay.hidden = true; } });
    window.addEventListener("dragover", e => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener("drop", e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; overlay.hidden = true; drop.classList.remove("drag");
      const f = e.dataTransfer.files[0];
      if (f) run(f);
    });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) paint(); });
    window.addEventListener("adcap-trackers-changed", paint);
    paint();
    setInterval(paint, 60000);                      // keep "n min ago" fresh
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();

  return {
    VERSION, SaveError, LIMIT, hashKey, entry, readCookie, writeCookie, parseCSV, errorText,
    /** Call fn whenever a save was imported (in this tab). */
    onImport: fn => window.addEventListener("adcap-save-imported", e => fn(e.detail)),
    /** Trackers call this after saving by hand, so the widget can show "changed since import". */
    changed: () => window.dispatchEvent(new Event("adcap-trackers-changed")),
  };
})();
