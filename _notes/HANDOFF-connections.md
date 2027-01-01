# Handover: a "Connections" collection page (current game) with save import

Goal: a page like `/AdCap/collection/` but for the game's **Connections** (the card
collection: 25 pages, 234 cards). The user ticks off cards and copy counts, or imports
the save, and sees per-page tier and milestone progress. Suggested path:
`/AdCap/connections/`, plus a card on `/AdCap/index.html`. Current game only: the
legacy client has no Connections.

Everything below was checked on 2027-01-01 against the cached game config, the
decompiled client (`AdVentureCapitalist-Mod/cs/`) and a real save.

## Data (no CSV exists yet, build one)

All in the cached shared config, newest by mtime:
`/games/Games/Steam/steamapps/compatdata/346900/pfx/drive_c/users/steamuser/AppData/Local/Temp/Hyper Hippo Productions Ltd_/AdCap!/hh/Application-Shared-Config.<hash>.json`

| key | count | fields that matter |
|---|---|---|
| `CollectablePages` | 25 | `ID` (`allstar`, `earth`, …), `BalanceID`, `Order` (<0 = the 4 planet pages, evergreen; ≥0 = event pages), `CollectableItemIDs` (9–12 cards each), `TitleLocalizationKey`, `CollectableSilver/Gold/PlatinumRewardValue` (2 / 5 / 25 on every page), `VaultIDs` |
| `CollectableItems` | 234 | `ID` (`connection.<page>.<card>`), `InventoryID` (`inventory.connection.<page>.<card>`), `Order`, `JobTitle`, `Skill`, `NameLocalizationKey` |
| `CollectableRewardThresholds` | 4 | locked 0, silver 1, gold 3, platinum 10 copies |
| `CollectablePageProgressRewards` | 100 | `PageId`, `PercentAsInt` (25/50/75/100), `Reward{RewardID, Amount}` |
| `CollectableExchanges` | 1 | 1 surplus copy → 5 `currency.secondary` (Mega Bucks) |
| `InventoryItems` | 234 `inventory.connection.*` | `AssetManifestID` = `manifest.inventory.connection.<page>.<card>` (icon lookup) |

English text: `AdVentureCapitalist-Mod/tools/equipment-csv/loc_en.json` (16k keys, built by
that folder's `build_equipment_csv.py`). Example: `ID_DATA_ITEM_NAME_ALLSTAR_BUBSY_MANAGER`
= "Bubsy Casanova", `ID_DATA_JOB_TITLE_…` = "Maritime Romeo". Page names come from
`TitleLocalizationKey` (e.g. `ID_DATA_EVENT_NAME_ALLSTAR`). The mod's `COLLECTIONS.md`
has the milestone reward table and the progress maths.

Suggested: a `tools/export_connections.py` in this repo that writes
`AdCap/connections/connections.csv` (page, order, card id, inventory id, name, job
title, skill) and `pages.json` (id, name, balance, order, rewards), in the style of
`tools/export_collection_assets.py`.

## Rules to show (from `Scaffold.Collectables.CollectablePageModel`)

- **Card tier** by copies: silver ≥1, gold ≥3, platinum ≥10.
- **Page tier** (`CheckForThresholdIncrease`): silver when *every* card on the page
  is ≥1, gold when every card is ≥3, platinum when every card is ≥10.
- **Page tier rewards** apply only on that page's own board (`BalanceID` = the active
  balance):
  - silver: Flex Credit (ad) boost +2;
  - gold: "speed" `FromPercentIncremental(1/5)`, i.e. ×6 speed with no gear;
  - platinum: "output" `FromPercentIncremental(25)`, i.e. +2,500% in the same pool as
    profit gear.
  These are the tiers the gear optimizer asks for as "Collection page".
- **Milestones**: progress % = Σ min(copies, 10) / (10 × cards); rewards at
  25/50/75/100 %. The save's `Collectables` block keeps the claimed flags.
- **Surplus**: copies beyond platinum (10) can be exchanged, 1 → 5 Mega Bucks. Verify
  the exact surplus rule in `CollectablePageModel` (`IsCardSurplusPresent`) before
  showing it.

## Save import: reuse the equipment tracker's code

`/AdCap/collection/index.html` → `readSave()` already parses the PC save (registry value
`save.shared.data_h<hash>` from a `reg export` file or Proton's `user.reg`): outer JSON
→ `serializedGameData` (base64 + zlib) → `Blocks` → the `Inventory` block →
`InventoryItemSaveDatas`. Cards are there like equipment: `DefinitionID` =
`inventory.connection.<page>.<card>`, copies = `ItemQuantityMantissa × 10^ItemQuantityExponent`.
The test save lists all 234 cards, with 0 for the ones not owned. The same file also has a
`Collectables` block (`PageSaveDatas[{PageID, milestoneAwardIDs, milestoneAwardFlags}]`)
if claimed milestones should be shown. Copy the import UI and instructions (Windows,
Proton, Steam Deck paths) from the collection page; only the item mapping changes.

## Icons (not solved yet)

Each card has `manifest.inventory.connection.<page>.<card>`. The equipment exporter
resolves manifests through the addressables catalog
(`StreamingAssets/aa/catalog.bin`) plus the cached bundles
(`…/AppData/LocalLow/Unity/Hyper Hippo Productions Ltd__AdCap!`), reading a sprite
GUID field off the manifest MonoBehaviour. Check which field the connection manifests
use and which bundle holds them; the bundle may only be cached after the Collections
screen has been opened in game. Page icons: the page's `Manifest`
(`manifest.collectable.page.event` etc.). Same venv: UnityPy, Pillow, addressablestools.

## Storage and the gear optimizer

- Save progress the way the collection tracker does: cookies with `Path=/AdCap/`
  (chunked, 5-char FNV hash + 2-char base-36 count; see `encode`/`decode` there). Use
  your own prefix, e.g. `adcap_connections_`.
- Because the path is `/AdCap/`, the gear optimizer (`assets/gear-optimizer.js`) could
  then work out the page tier of the selected board and pre-fill its "Collection page"
  select (`colTier`: 0 none, 1 silver, 2 gold, 3 platinum). The mapping is a page's
  `BalanceID` = `balance.<key>` for the optimizer's `ctx` key.

## Conventions in this repo

- Shared `assets/site.css`, breadcrumbs, the `.cards` hub list, and the Hyper Hippo
  credits footer (copy it from the collection page).
- Plain HTML + inline or shared JS, no build step. Test with
  `python3 -m http.server` and Playwright/Firefox. The user reviews on a local server
  before anything is pushed: pushing to `main` publishes.
