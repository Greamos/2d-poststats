<img src="https://raw.githubusercontent.com/Greamos/deadlock-postgame-map/main/img/hero.png" alt="2D-POSTSTATS — the post-game map, board and career view for Deadlock" width="100%">

# 2D-POSTSTATS

The 2D replay of a played Deadlock match — plus the scoreboard, the table, a player dossier, VS and a career view —
drawn by a hosted web page inside the game's own post-game screen.

This pak adds one button to the post-game page. Press it and the page fills the screen; press its **Close** and you are
back on the normal post-game screen. That is all this repo ships: the host.

**The page is not in this repo.** It is a website:

```
https://greamos.github.io/deadlock-postgame-map/replay.html
```

The page's source and its releases live in
[Greamos/deadlock-postgame-map](https://github.com/Greamos/deadlock-postgame-map) — read the README there for what the
views are and for screenshots.

## Why it is built this way

Panorama — the game's UI system — has no `fetch`, no `XMLHttpRequest`, no canvas worth the name and no `aspect-ratio`,
and its layout engine derives sizes in ways that cost this view six failed rebuilds. A CEF panel has all of it. So the
view lives on the web, where it can be fixed in minutes, and the mod is a host with nothing to draw.

**Updates are therefore free.** Anything inside the page changes by pushing to the page's repo: no pak rebuild, no
relaunch, no download for anyone who already has the mod. Only the *seam* needs a new pak.

| you want to change | what ships |
|---|---|
| the map, trails, markers, panes, timeline, colours, copy, a whole new view | a push to the page's repo |
| the button, the panel, the URL, the version token, the Close sentinel, the match echo | a new pak here |

## Install

1. Copy the built pak into `game/citadel/addons/` under a free slot, e.g. `pak01_dir.vpk`.
   The number matters: **only one pak can own the post-game page, and the lowest number wins.**
2. Relaunch. Paks are read at startup.

Through the Deadlock Mod Manager: install it from the Mods Store, or add the built pak as a local mod and let the
manager assign the slot. (The manager's native-source protocol — a descriptor this repo could publish — is documented
by its authors but not in any released build yet; the Store route is what works today.)

### If you also run QOLLOCK

QOLLOCK overrides the same page. Whichever pak number is lower owns it:

- **This mod below QOLLOCK's number** (ours `pak01`, QOLLOCK `pak02`): our page wins; QOLLOCK's detailed board does not
  load there, and the native page plus our button is what you get. QOLLOCK's HUD and settings are unaffected.
- **This mod above QOLLOCK's number** (ours `pak50`): QOLLOCK's page wins, our button never appears, and the map is
  reached through QOLLOCK's own view switch instead (QOLLOCK ships a `pg_addon` seam for exactly that).

Two owners of one path is not a bug you can have both halves of.

## The optional helper

There is a small loopback helper that makes the page faster and cheaper — a match you have opened once opens from
disk with no API request, and a replay on your disk is parsed locally. **It is optional**: with this pak alone the page
works, reading `api.deadlock-api.com`. Prebuilt for Windows and Linux in the
[page repo's releases](https://github.com/Greamos/deadlock-postgame-map/releases), and `poststats-local --check`
prints what it found before you trust it.

## Build

Needs a Source 2 Panorama compiler (`resourcecompiler.exe`) and packer (`CSDKCfgVPK.exe`) — the Deadlock CSDK. Both run
under wine on Linux.

```sh
CSDK=/path/to/Reduced_CSDK_12 python3 build.py
# -> build/2DPOSTSTATS-built_dir.vpk  (37 660 B, seven compiled files)
```

`build.py` stages `panorama/` into the CSDK content tree, compiles only what changed, prunes compiled output whose
source is gone, and packs. It prints the entry list it produced; a build that ships fewer files than the seven below is
a failed build, not a small one.

The canonical wrapper is `tools/build_poststats.py` in the parent project (it writes `build/2DPOSTSTATS-built_dir.vpk`
and is what the release notes assume); `build.py` here is the mod's own and writes under this folder. Both produce the
same bytes from a clean CSDK tree.

## The seven files

| path | what it is |
|---|---|
| `panorama/layout/post_game/citadel_db_page_post_game_new.xml` | the shipped post-game page, changed only by one button, one empty container and one wait card |
| `panorama/layout/citadel_hud_and_db_overlay.xml` | the overlay the match id is read from |
| `panorama/layout/citadel_db_page_profile_match_history.xml` | the history page the id probe watches |
| `panorama/styles/post_game/2d_poststats.css` | a sheet on ids the native sheet never uses |
| `panorama/scripts/post_game/2d_poststats.js` | the host: match id in, page panel out, `2DPS:MATCH` back |
| `panorama/scripts/hud/2d_matchid.js` | the id as the HUD sees it |
| `panorama/scripts/dashboard/2d_history.js` | what the Career tab's rows carry |

- [How it works](docs/HOW-IT-WORKS.md) — the pieces, the panel lifecycle, the channels, and the traps that cost a round
  each.
- [Handoff](docs/HANDOFF.md) — where this stands, what is unverified, and what to do next.

## Log

```
grep -E '\[2DPS\]' game/citadel/console.log
```

`ready, page is …` · `open <matchId>` · `page finished loading` · `the page named match <id>` · `the page drew match X
while Y was asked for: reopening once` · `the page reported 2DPS-ERROR: …` · `closed; the native page is back and the
next press loads again`.

A blank screen with `page did not answer within 9 s` is the panel not reaching the page, not the page being wrong. A
page error now reaches this log instead of leaving a blank panel: the page writes its fault into the document title,
which is the only channel a CEF panel gives back.

## License

Original code and copy in this repository — the four scripts, the stylesheet, the build script and the tools — are
Copyright (c) 2026 Greamos, licensed under the [PolyForm Strict License 1.0.0](LICENSE). Read it, run it, learn from
it. Publishing a copy, shipping a modified version, or using it commercially needs written permission from the
copyright holder.

That license does not reach Valve's side of this mod. Three of the shipped layout files are Valve's own pages,
reconstructed and then overridden, so the original markup in them is Valve's — as is the font the stylesheet names
and every `s2r://` resource it includes. Deadlock, Source 2, Valve and Panorama belong to Valve Corporation. This is
an unofficial fan modification, not affiliated with, endorsed by, sponsored by or approved by Valve, and nothing
here grants any right to the game's assets or trademarks.

[NOTICE](NOTICE) draws those boundaries file by file.
