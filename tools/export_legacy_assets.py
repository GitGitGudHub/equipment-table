#!/usr/bin/env python3
"""Export the equipment data and icons for the legacy AdCap pages (/AdCap-legacy/)
from the legacy Steam build (Unity 2018.3, client 7.4.4; Steam depot 346903).

Sources
  Game config  <persistentDataPath>/<key>-<client>-<ver>.gamedata, the JSON the
               legacy client downloads from PlayFab title data and caches (see
               AdCap.DataService.GetGameDataStream in the decompiled client). Linux
               native: ~/.config/unity3d/Hyper Hippo Productions Ltd_/AdCap!/.
               Its "Items" list holds every item with inline English text.
               Rows are filtered the way InventoryService.LoadInventoryData does
               for Steam: Platforms empty or containing "Steam".
  Icons        adventure-capitalist_Data/resources.assets: Resources/ItemIcons/<IconName>
               sprites (suits and their pieces). Badges are NOT in the install:
               IconService loads them from the downloaded "bundled_badges" asset
               bundle, whose CDN (hyperhippo.ssl.hwcdn.net) is gone. Pass that bundle
               with --badges-bundle if you have it; otherwise each badge uses the
               icon of the live badge with the same name from ../AdCap/collection/
               (all 111 Steam badges have one).

Writes
  AdCap-legacy/equipment/equipment.csv   one row per head/shirt/pants/badge/trophy,
                                         suit (SuitSet) data denormalized into set_*
  AdCap-legacy/collection/icons/<id>.webp   items + suits, ICON px square
  AdCap-legacy/collection/sets.json         {suit id: {"name": ...}}

Needs UnityPy and Pillow (the system python has neither):
    python3 -m venv ~/.venvs/unitypy && ~/.venvs/unitypy/bin/pip install UnityPy Pillow
    ~/.venvs/unitypy/bin/python -I tools/export_legacy_assets.py
"""
import argparse
import csv
import glob
import json
import os
import re
import shutil
import sys

import UnityPy
from PIL import Image

HOME = os.path.expanduser("~")
DEPOT = os.path.join(HOME, ".steam/debian-installation/steamrt64/steamapps/content/app_346900/depot_346903")
CONFIG_DIRS = [os.path.join(HOME, ".config/unity3d/Hyper Hippo Productions Ltd_/AdCap!")]

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(SITE, "AdCap-legacy")
LIVE_CSV = os.path.join(SITE, "AdCap", "equipment", "equipment.csv")
LIVE_ICONS = os.path.join(SITE, "AdCap", "collection", "icons")
ICON = 128

TYPE = {"Head": "head", "Shirt": "shirt", "Pants": "pants", "Badge": "badge", "Trophy": "trophy"}
RARITY = ["common", "uncommon", "rare", "super.rare", "ultra.rare", "legendary"]   # RarityRank 0-5
CURRENCY = {"GoldBonus": "Gold", "MegaBucks": "Mega Bucks"}
COLUMNS = ["id", "type", "rarity_id", "group_id", "max_level", "growth_rate",
           "modifier_effect", "modifier_target", "modifier_location", "modifier_intensity",
           "is_percentage", "icon_name", "image_name",
           "set_name", "set_rarity_id", "set_bonus", "set_modifier_type", "set_is_percentage",
           "set_bonus_currency", "set_description_en", "name_en", "description_en"]

def num(v):
    """Config numbers as the game holds them (floats), printed without noise."""
    if v is None or v == "":
        return ""
    return repr(float(v)).removesuffix(".0") if float(v) == int(float(v)) else f"{float(v):.6g}"

def text(v):
    return (v or "").replace("/n", "\n").strip()

def rarity(it):
    r = it.get("RarityRank")
    return "" if r is None else "rarity." + RARITY[r]

def on_steam(it):
    return not it.get("Platforms") or "Steam" in it["Platforms"]

def newest_gamedata():
    hits = [p for d in CONFIG_DIRS for p in glob.glob(os.path.join(d, "*.gamedata"))]
    return max(hits, key=os.path.getmtime) if hits else None

def render(sprite):
    """Full sprite rect (keeps the game's padding), fitted into ICON x ICON."""
    sp = sprite.read()
    tex = sp.m_RD.texture.read()
    img = tex.image.convert("RGBA")
    r = sp.m_Rect                                   # Unity rect origin is bottom-left
    top = tex.m_Height - (r.y + r.height)
    img = img.crop((round(r.x), round(top), round(r.x + r.width), round(top + r.height)))
    img.thumbnail((ICON, ICON), Image.LANCZOS)
    canvas = Image.new("RGBA", (ICON, ICON), (0, 0, 0, 0))
    canvas.paste(img, ((ICON - img.width) // 2, (ICON - img.height) // 2))
    return canvas

def sprites_by_name(path):
    env = UnityPy.load(path)
    found = {}
    for o in env.objects:
        if o.type.name == "Sprite":
            found.setdefault(o.peek_name(), o)
    return env, found

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--gamedata", help="cached legacy game config (default: newest *.gamedata)")
    ap.add_argument("--depot", default=DEPOT, help="legacy game folder (has adventure-capitalist_Data)")
    ap.add_argument("--badges-bundle", help="the legacy bundled_badges asset bundle, if you have it")
    a = ap.parse_args()

    gamedata = a.gamedata or newest_gamedata()
    if not gamedata:
        sys.exit("no cached *.gamedata found - run the legacy game once, or pass --gamedata")
    data = json.load(open(gamedata, encoding="utf-8"))
    items = [it for it in data["Items"] if on_steam(it)]
    ids = [it["ItemId"] for it in items]
    if len(ids) != len(set(ids)):
        sys.exit("duplicate ItemId after the Steam filter")
    suits = {it["ItemId"]: it for it in items if it["ItemType"] == "SuitSet"}
    gear = sorted((it for it in items if it["ItemType"] in TYPE), key=lambda it: it["ItemId"])

    # ---- CSV -------------------------------------------------------------
    rows = []
    for it in gear:
        s = suits.get(it.get("ItemSetId") or "")
        if it.get("ItemSetId") and not s:
            sys.exit(f"{it['ItemId']}: unknown suit {it['ItemSetId']}")
        rows.append({
            "id": it["ItemId"], "type": TYPE[it["ItemType"]], "rarity_id": rarity(it),
            "group_id": it.get("ItemSetId") or "", "max_level": it.get("MaxLevel", ""),
            "growth_rate": num(it.get("BonusGrowthRate")),
            "modifier_effect": "" if it.get("ItemBonusType") in (None, "NA") else it["ItemBonusType"],
            "modifier_target": "" if it.get("ItemBonusTarget") in (None, "NA") else it["ItemBonusTarget"],
            "modifier_location": it.get("BonusCustomData") or "",
            "modifier_intensity": num(it.get("BonusAmount")),
            "is_percentage": str(bool(it.get("IsPercentage"))).lower(),
            "icon_name": it.get("IconName") or "", "image_name": it.get("ImageName") or "",
            "set_name": s["ItemName"] if s else "", "set_rarity_id": rarity(s) if s else "",
            "set_bonus": num(s.get("BonusAmount")) if s else "",
            "set_modifier_type": "" if not s or s.get("ItemBonusType") == "NA" else s["ItemBonusType"],
            "set_is_percentage": str(bool(s.get("IsPercentage"))).lower() if s else "",
            "set_bonus_currency": CURRENCY.get(s.get("ItemBonusType"), "") if s else "",
            "set_description_en": text(s.get("Description")) if s else "",
            "name_en": it["ItemName"].strip(), "description_en": text(it.get("Description")),
        })
    os.makedirs(os.path.join(OUT, "equipment"), exist_ok=True)
    with open(os.path.join(OUT, "equipment", "equipment.csv"), "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, COLUMNS, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)

    # ---- sets.json -------------------------------------------------------
    used = {r["group_id"] for r in rows if r["group_id"]}
    icons_dir = os.path.join(OUT, "collection", "icons")
    os.makedirs(icons_dir, exist_ok=True)
    with open(os.path.join(OUT, "collection", "sets.json"), "w", encoding="utf-8") as f:
        json.dump({sid: {"name": suits[sid]["ItemName"].strip()} for sid in sorted(used)},
                  f, indent=1, ensure_ascii=False, sort_keys=True)
        f.write("\n")

    # ---- icons -----------------------------------------------------------
    for old in glob.glob(os.path.join(icons_dir, "*.webp")):
        os.remove(old)
    _env, sprites = sprites_by_name(os.path.join(a.depot, "adventure-capitalist_Data", "resources.assets"))
    if a.badges_bundle:
        _benv, extra = sprites_by_name(a.badges_bundle)
        sprites = {**extra, **sprites}
    norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())
    live = {norm(r["name_en"]): r["id"] for r in csv.DictReader(open(LIVE_CSV, encoding="utf-8"))
            if r["type"] == "badge"}

    wanted = [(it["ItemId"], it) for it in gear if it["ItemType"] != "Trophy"]
    wanted += [(sid, suits[sid]) for sid in sorted(used)]
    from_game, from_live, missing = 0, [], []
    for key, it in wanted:
        dst = os.path.join(icons_dir, key + ".webp")
        o = sprites.get(it.get("IconName"))
        if o is not None:
            render(o).save(dst, "WEBP", quality=88, method=6)
            from_game += 1
            continue
        lid = it["ItemType"] == "Badge" and live.get(norm(it["ItemName"]))
        if lid and os.path.exists(os.path.join(LIVE_ICONS, lid + ".webp")):
            shutil.copyfile(os.path.join(LIVE_ICONS, lid + ".webp"), dst)
            from_live.append(key)
        else:
            missing.append(key)

    badges = sum(r["type"] == "badge" for r in rows)
    print(f"gamedata: {os.path.basename(gamedata)}")
    print(f"{len(rows)} rows ({badges} badges), {len(used)} suits; icons: {from_game} from the legacy "
          f"game files, {len(from_live)} badges from the live icons, missing: {missing or 'none'}")
    sys.stdout.flush()
    os._exit(1 if missing else 0)   # skip teardown: UnityPy can segfault at exit

if __name__ == "__main__":
    main()
