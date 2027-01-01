#!/usr/bin/env python3
"""Export the icons and set names the AdCap collection page (/AdCap/collection/)
needs, straight from a local Steam install of AdVenture Capitalist.

Join chain, per row of AdCap/equipment/equipment.csv (trophies are skipped):
  asset_manifest_id  -> MonoBehaviour of that name in the equipment bundle
  .GalleryIcon GUID  -> StreamingAssets/aa/catalog.bin -> asset path + bundle
  asset path         -> that bundle's m_Container -> Sprite -> PNG
(badge icons sit in the badges bundle, clothing icons in the equipment bundle)
Sets use manifest.<group_id>: .icon for the picture, .titleKey for the name
(resolved through the English localization table, see LOC below).

Writes, under AdCap/collection/:
  icons/<item id>.webp   one per item, ICON px square, transparent background
  icons/<set id>.webp    one per set (the game's "suit" icon)
  sets.json              {group_id: {"name": ...}} for the set headings

Needs UnityPy, Pillow and addressablestools (the system python has none of them):
    python3 -m venv /tmp/collection-venv
    /tmp/collection-venv/bin/pip install UnityPy Pillow addressablestools
    /tmp/collection-venv/bin/python -I tools/export_collection_assets.py
The equipment bundle is only cached after the game has run once.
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
BUNDLE_ROOT = ("/games/Games/Steam/steamapps/compatdata/346900/pfx/drive_c/users/steamuser/"
               "AppData/LocalLow/Unity/Hyper Hippo Productions Ltd__AdCap!")
# English localization table as extracted by the mod repo's build_equipment_csv.py.
LOC = "/home/zoe/Documents/code/AdVentureCapitalist-Mod/tools/equipment-csv/loc_en.json"

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSV_PATH = os.path.join(SITE, "AdCap", "equipment", "equipment.csv")
OUT = os.path.join(SITE, "AdCap", "collection")
ICON = 128          # displayed at 64 CSS px, so this stays sharp on 2x screens
TYPES = {"head", "shirt", "pants", "badge"}


def cached_bundle(bundle_name):
    """Cached __data of a bundle, by the hash at the end of its catalog file name."""
    m = re.search(r"_([0-9a-f]{32})\.bundle$", bundle_name)
    hits = m and glob.glob(os.path.join(BUNDLE_ROOT, "*", m.group(1), "__data"))
    return hits[0] if hits else None


class Bundles:
    """Lazily loaded bundles: asset path -> Sprite object, per bundle."""
    def __init__(self):
        self.envs, self.sprites = [], {}

    def sprites_of(self, path):
        if path not in self.sprites:
            env = UnityPy.load(path)
            self.envs.append(env)            # keep alive: sprites read from it later
            objs = {o.path_id: o for o in env.objects}
            ab = next(o for o in env.objects if o.type.name == "AssetBundle").read_typetree()
            found = {}
            for asset_path, info in ab["m_Container"]:
                o = objs.get(info["asset"]["m_PathID"])
                if o is not None and o.type.name == "Sprite":
                    found[asset_path.lower()] = o
            self.sprites[path] = found
        return self.sprites[path]


def render(sprite):
    """The sprite's full rect (keeps the game's padding), fitted into ICON x ICON."""
    sp = sprite.read()
    tex = sp.m_RD.texture.read()
    img = tex.image.convert("RGBA")           # UnityPy returns it upright
    r = sp.m_Rect                             # Unity rect origin is bottom-left
    top = tex.m_Height - (r.y + r.height)
    img = img.crop((round(r.x), round(top), round(r.x + r.width), round(top + r.height)))
    img.thumbnail((ICON, ICON), Image.LANCZOS)
    canvas = Image.new("RGBA", (ICON, ICON), (0, 0, 0, 0))
    canvas.paste(img, ((ICON - img.width) // 2, (ICON - img.height) // 2))
    return canvas


def main():
    raw = open(CATALOG, "rb").read()
    resources = addressablestools.parse_binary(raw).resources
    m = re.search(rb"equipment_asset_group_assets_equipment_[0-9a-f]{32}\.bundle", raw)
    eq = m and cached_bundle(m.group(0).decode())
    if not eq:
        sys.exit("equipment bundle not cached yet - start the game once")
    bundles = Bundles()
    bundles.sprites_of(eq)
    env = bundles.envs[0]

    manifests = {}

    def read_manifests(env):
        for o in env.objects:
            if o.type.name == "MonoBehaviour":
                try:
                    t = o.read_typetree()
                except Exception:
                    continue
                if t.get("m_Name", "").startswith("manifest.equipment."):
                    manifests.setdefault(t["m_Name"], t)
    read_manifests(env)

    def manifest(name):
        """Most manifests are in the equipment bundle; follow the catalog for the rest."""
        if name not in manifests:
            for loc in resources.get(name, []):
                for dep in loc.dependencies or []:
                    path = cached_bundle(str(dep.internal_id))
                    if path and path not in bundles.sprites:
                        bundles.sprites_of(path)
                        read_manifests(bundles.envs[-1])
        return manifests.get(name)

    def sprite_for(guid):
        for loc in resources.get(guid, []):
            for dep in loc.dependencies or []:
                path = cached_bundle(str(dep.internal_id))
                o = path and bundles.sprites_of(path).get(str(loc.internal_id).lower())
                if o is not None:
                    return o
        return None

    loc = json.load(open(LOC, encoding="utf-8"))
    rows = [r for r in csv.DictReader(open(CSV_PATH, encoding="utf-8")) if r["type"] in TYPES]
    os.makedirs(os.path.join(OUT, "icons"), exist_ok=True)
    missing, sets = [], {}

    def export(key, guid):
        o = sprite_for(guid) if guid else None
        if o is None:
            missing.append(key)
            return
        render(o).save(os.path.join(OUT, "icons", key + ".webp"), "WEBP", quality=88, method=6)

    for r in rows:
        m = manifest(r["asset_manifest_id"])
        export(r["id"], m and m["GalleryIcon"]["m_AssetGUID"])
    for gid in sorted({r["group_id"] for r in rows if r["group_id"]}):
        m = manifest("manifest." + gid)
        name = m and loc.get(m["titleKey"]["id"])
        if not name:
            missing.append(gid + " (name)")
        sets[gid] = {"name": name or gid.rsplit(".", 1)[-1].title()}
        export(gid, m and m["icon"]["m_AssetGUID"])

    with open(os.path.join(OUT, "sets.json"), "w", encoding="utf-8") as f:
        json.dump(sets, f, indent=1, ensure_ascii=False, sort_keys=True)
        f.write("\n")
    print(f"{len(rows)} items, {len(sets)} sets, missing: {missing or 'none'}")
    sys.stdout.flush()
    os._exit(1 if missing else 0)   # skip teardown: UnityPy can segfault at exit


if __name__ == "__main__":
    main()
