# 2D-POSTSTATS

The 2D replay of a played Deadlock match, drawn by a hosted web page inside the game's own post-game screen.

This pak adds one button — **2D POSTSTATS** — to the post-game page. Press it and the replay page fills the screen:
every player's path with a fading trail, hero icons, deaths, heat, structures, objectives, ziplines, camps, a
scrubbable timeline and seven tabs of match detail. Press the page's **Close** and you are back on the normal
post-game screen.

The page is not in this repo. It is a website:

```
https://greamos.github.io/deadlock-postgame-map/replay.html
```

It fetches the match itself from [api.deadlock-api.com](https://api.deadlock-api.com) — `/v1/matches/{id}/metadata`,
`/v1/assets/map`, `/v1/assets/heroes` — and draws it in the browser. This pak only knows *which match* to show.

## Why it is built this way

Panorama — the game's UI system — has no `fetch`, no `XMLHttpRequest`, no canvas worth the name and no `aspect-ratio`,
and its layout engine derives sizes in ways that cost this view six failed rebuilds. A CEF panel has all of it. So the
view lives on the web, where it can be fixed in minutes, and the mod is a three-file host with nothing to draw.

**That also means updates are free.** Anything inside the page changes by pushing to the page's repo: no pak rebuild,
no relaunch, no download for anyone who already has the mod. Only the *seam* — the button, the panel, the URL, the
version token — needs a new pak.

| you want to change | what ships |
|---|---|
| the map, trails, markers, panes, timeline, colours, copy, a whole new layer | a push to the page's repo |
| the button, the panel, the URL, the version token, the Close sentinel | a new pak here |

## Install

1. Copy `2DPOSTSTATS-built_dir.vpk` into `game/citadel/addons/` and rename it to a free slot, e.g. `pak03_dir.vpk`.
   The number matters: **only one pak can own the post-game page, and the lowest number wins.**
2. Relaunch. Paks are read at startup.

Installed through the Deadlock Mod Manager? Add it as a local mod and let the manager assign the number.

### If you also run QOLLOCK

QOLLOCK overrides the same page. Whichever pak number is lower owns it:

- **This mod below QOLLOCK's number** (e.g. ours `pak01`, QOLLOCK `pak02`): our page wins, QOLLOCK's detailed board does
  not load there, and the native page plus our button is what you get. QOLLOCK's HUD and settings are unaffected.
- **This mod above QOLLOCK's number** (e.g. ours `pak50`): QOLLOCK's page wins, our button never appears, and the map is
  reached through QOLLOCK's own view switch instead (QOLLOCK ships a `pg_addon` seam for exactly that).

Pick one. Two owners of one path is not a bug you can have both halves of.

## Build

Needs a Source 2 Panorama compiler (`resourcecompiler.exe`) and packer (`CSDKCfgVPK.exe`) — the Deadlock CSDK. Both run
under wine on Linux.

```sh
CSDK=/path/to/Reduced_CSDK_12 python3 build.py
# -> build/2DPOSTSTATS-built_dir.vpk  (about 15 KB, three compiled files)
```

`build.py` stages `panorama/` into the CSDK content tree, compiles only what changed, prunes compiled output whose
source is gone, and packs. It prints the entry list it produced; a build that ships fewer files than the three below is
a failed build, not a small one.

## The three files

| path | what it is |
|---|---|
| `panorama/layout/post_game/citadel_db_page_post_game_new.xml` | the shipped post-game page, unchanged except one button, one empty container and one wait card |
| `panorama/styles/post_game/2d_poststats.css` | a sheet on ids the native sheet never uses |
| `panorama/scripts/post_game/2d_poststats.js` | the host: match id in, page panel out |

- [How it works](docs/HOW-IT-WORKS.md) — the pieces, the panel lifecycle, the channels, and the traps that cost
  a round each.
- [Handoff](docs/HANDOFF.md) — where this stands, what is unverified, and what to do next.

## Log

```
grep -E '\[2DPS\]' game/citadel/console.log
```

`ready, page is …` · `open <matchId>` · `page finished loading` · `closed; the native page is back and the next press
loads again`. A blank screen with `page did not answer within 9 s` is the panel not reaching the page, not the page
being wrong.
