#!/usr/bin/env python3
"""Export the data and card icons the AdCap Connections page (/AdCap/connections/)
needs, from a local Steam install of AdVenture Capitalist (current game).

Data comes from the game's cached shared config (newest
Application-Shared-Config.<hash>.json by mtime):
  CollectablePages                -> pages.json (id, name, balance, order, tier rewards)
  CollectableItems                -> connections.csv (one row per card)
  CollectablePageProgressRewards  -> pages.json "milestones"
  CollectableRewardThresholds     -> pages.json "thresholds"
  CollectableExchanges            -> pages.json "exchange"
English text from the mod repo's loc_en.json (see LOC).

Icons: CollectableItems.InventoryID -> InventoryItems.AssetManifestID
  -> MonoBehaviour of that name (connections bundle) -> .icon GUID
  -> StreamingAssets/aa/catalog.bin -> asset path + bundle -> Sprite -> WebP.

Writes, under AdCap/connections/:
  connections.csv, pages.json, icons/<card id>.webp

Same venv as export_collection_assets.py:
    /tmp/collection-venv/bin/python -I tools/export_connections.py
"""
import csv
import glob
import json
import os
import re
import sys

import addressablestools
import UnityPy
from PIL import Image

GAME_DIR = "/games/Games/Steam/steamapps/common/AdVenture Capitalist"
CATALOG = os.path.join(GAME_DIR, "adventure-capitalist_Data", "StreamingAssets", "aa", "catalog.bin")
PFX = "/games/Games/Steam/steamapps/compatdata/346900/pfx/drive_c/users/steamuser/AppData"
BUNDLE_ROOT = os.path.join(PFX, "LocalLow/Unity/Hyper Hippo Productions Ltd__AdCap!")
CONFIG_GLOB = os.path.join(PFX, "Local/Temp/Hyper Hippo Productions Ltd_/AdCap!/hh/Application-Shared-Config.*.json")
LOC = "/home/zoe/Documents/code/AdVentureCapitalist-Mod/tools/equipment-csv/loc_en.json"

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(SITE, "AdCap", "connections")
ICON = 128          # shown at 64 CSS px


def cached_bundle(bundle_name):
    m = re.search(r"_([0-9a-f]{32})\.bundle$", bundle_name)
    hits = m and glob.glob(os.path.join(BUNDLE_ROOT, "*", m.group(1), "__data"))
    return hits[0] if hits else None


class Bundles:
    """Lazily loaded bundles: sprites by asset path, MonoBehaviours by m_Name."""
    def __init__(self):
        self.envs, self.sprites, self.manifests = [], {}, {}

    def load(self, path):
        if path in self.sprites:
            return self.sprites[path]
        env = UnityPy.load(path)
        self.envs.append(env)
        objs = {o.path_id: o for o in env.objects}
        found = {}
        for o in env.objects:
            if o.type.name == "AssetBundle":
                for asset_path, info in o.read_typetree()["m_Container"]:
                    x = objs.get(info["asset"]["m_PathID"])
                    if x is not None and x.type.name == "Sprite":
                        found[asset_path.lower()] = x
            elif o.type.name == "MonoBehaviour":
                try:
                    t = o.read_typetree()
                except Exception:
                    continue
                if t.get("m_Name", "").startswith("manifest.inventory.connection."):
                    self.manifests.setdefault(t["m_Name"], t)
        self.sprites[path] = found
        return found


def render(sprite):
    sp = sprite.read()
    tex = sp.m_RD.texture.read()
    img = tex.image.convert("RGBA")
    r = sp.m_Rect
    top = tex.m_Height - (r.y + r.height)
    img = img.crop((round(r.x), round(top), round(r.x + r.width), round(top + r.height)))
    img.thumbnail((ICON, ICON), Image.LANCZOS)
    canvas = Image.new("RGBA", (ICON, ICON), (0, 0, 0, 0))
    canvas.paste(img, ((ICON - img.width) // 2, (ICON - img.height) // 2))
    return canvas


def main():
    cfg_path = max(glob.glob(CONFIG_GLOB), key=os.path.getmtime)
    cfg = json.load(open(cfg_path, encoding="utf-8"))
    loc = json.load(open(LOC, encoding="utf-8"))
    text = lambda key, fallback="": loc.get(key) or fallback

    items = {c["ID"]: c for c in cfg["CollectableItems"]}
    manifest_of = {i["ID"]: i.get("AssetManifestID") for i in cfg["InventoryItems"]}
    thresholds = {t["Type"]: t["Amount"] for t in cfg["CollectableRewardThresholds"]}
    milestones = {}
    for m in cfg["CollectablePageProgressRewards"]:
        r = m["Reward"]
        milestones.setdefault(m["PageId"], []).append({
            "id": m["ID"], "percent": m["PercentAsInt"], "reward": r["RewardID"],
            "amount": r["Amount"], "reward_name": text("ID_DATA_ITEM_NAME_" + {
                "inventory.consumable.time.warp.express": "TIME_WARP_EXPRESS",
                "inventory.consumable.time.warp.1": "TIME_WARP_1",
                "inventory.consumable.angel.claim": "ANGEL_CLAIM",
                "currency.premium": "GOLD"}.get(r["RewardID"], "?"), r["RewardID"])})
    ex = cfg["CollectableExchanges"][0]

    pages, rows = [], []
    for p in sorted(cfg["CollectablePages"], key=lambda p: p["Order"]):
        pages.append({
            "id": p["ID"], "name": text(p["TitleLocalizationKey"], p["ID"]),
            "balance": p["BalanceID"], "order": p["Order"],
            "kind": "planet" if p["Order"] < 0 else "event",
            "silver": p["CollectableSilverRewardValue"], "gold": p["CollectableGoldRewardValue"],
            "platinum": p["CollectablePlatinumRewardValue"],
            "milestones": sorted(milestones.get(p["ID"], []), key=lambda m: m["percent"]),
        })
        cards = sorted((items[i] for i in p["CollectableItemIDs"]), key=lambda c: c["Order"])
        for c in cards:
            rows.append({
                "page": p["ID"], "order": c["Order"], "id": c["ID"], "inventory_id": c["InventoryID"],
                "name": text(c["NameLocalizationKey"], c["ID"].rsplit(".", 1)[-1]),
                "job_title": text(c.get("JobTitleLocalizationKey", ""), c.get("JobTitle", "")),
                "skill": text(c.get("SkillLocalizationKey", ""), c.get("Skill", "")),
            })

    os.makedirs(os.path.join(OUT, "icons"), exist_ok=True)
    with open(os.path.join(OUT, "connections.csv"), "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    with open(os.path.join(OUT, "pages.json"), "w", encoding="utf-8") as f:
        json.dump({"thresholds": thresholds,
                   "exchange": {"reward": ex["Reward"]["RewardID"], "amount": ex["Reward"]["Amount"],
                                "reward_name": text("ID_DATA_ITEM_NAME_MEGA_BUCKS", "Mega Bucks")},
                   "pages": pages}, f, indent=1, ensure_ascii=False)
        f.write("\n")

    # ---- icons
    raw = open(CATALOG, "rb").read()
    resources = addressablestools.parse_binary(raw).resources
    bundles = Bundles()

    def deps(key):
        for loc_ in resources.get(key, []):
            for dep in loc_.dependencies or []:
                path = cached_bundle(str(dep.internal_id))
                if path:
                    yield loc_, path

    def manifest(name):
        if name not in bundles.manifests:
            for _, path in deps(name):
                bundles.load(path)
                if name in bundles.manifests:
                    break
        return bundles.manifests.get(name)

    def sprite_for(guid):
        for loc_, path in deps(guid):
            o = bundles.load(path).get(str(loc_.internal_id).lower())
            if o is not None:
                return o
        return None

    missing = []
    for r in rows:
        m = manifest(manifest_of.get(r["inventory_id"]) or "")
        o = m and sprite_for(m["icon"]["m_AssetGUID"])
        if not o:
            missing.append(r["id"])
            continue
        render(o).save(os.path.join(OUT, "icons", r["id"] + ".webp"), "WEBP", quality=88, method=6)

    print(f"config {os.path.basename(cfg_path)}: {len(pages)} pages, {len(rows)} cards, "
          f"missing icons: {missing or 'none'}")
    sys.stdout.flush()
    os._exit(1 if missing else 0)   # skip teardown: UnityPy can segfault at exit


if __name__ == "__main__":
    main()
