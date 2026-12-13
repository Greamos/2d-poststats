# Handoff — 2D-POSTSTATS

State at the first public release. Read `docs/HOW-IT-WORKS.md` first; this file is what is proven, what is not, and
what to do next.

## What is proven, in the client

- The pak loads, the post-game page renders as the stock page, and the **2D POSTSTATS** pill sits bottom right.
- Pressing it opens a full-screen CEF panel showing the replay of the match on screen: real map art, 12 markers with
  hero icons and health, trails, deaths, heat, structures, objectives, ziplines, camps, the timeline and the panes.
- The page's **Close** button returns to the stock post-game page.
- Switching to another match and pressing again loads *that* match, not the previous one.
- With the view closed, nothing of the mod is on screen — the map does not reappear on later visits to the page.

## What is not verified

1. **Input inside the page beyond simple clicks.** Timeline scrubbing, hover readouts and the Display menu should work
   (it is a normal browser page and the panel takes focus), but they have not each been walked in the client. If the
   page draws and does not respond, the thing to try is the game's free-cursor state; that is a one-line probe.
2. **Older matches.** The map art was rebuilt in the **"City Never Sleeps" update, 2026-09-29** — same ±10752 world
   frame, entirely different streets. A match played before that date will draw on today's art and land in the wrong
   places. The page does not guard this yet. The fix is to compare the match's `start_time` against that date and either
   fetch the legacy map or say plainly that the match predates the map.
3. **A match the API has not ingested** returns `404`; the page shows its own error card. Not exercised for every
   queue type (street brawl, custom, bot matches).
4. **Full-screen size and windowed/multiple resolutions.** Everything was looked at on one resolution.

## What is missing from the view, on purpose

The page draws only what it can source honestly. Troopers, neutral camps, lane bosses, damage-by-type and the
kill feed family live behind the demo route (`POST /v1/matches/demo/query`, a job that returns a parquet artifact), which
this page does not call yet. Those panes say so in one line instead of printing a dash or an invented number.

## Next, in the order I would do them

1. **The map-era guard** (above). It is the only thing that can show a player wrong information rather than no
   information.
2. **The demo route**: troopers as density, not bodies; camps; damage split; kills with coordinates where they exist.
   The SQL and a minimal parquet reader (thrift compact, snappy, RLE_DICTIONARY) already exist in the companion feed page
   in the author's tooling; the family definitions are: `CNPC_Trooper` / `CNPC_TrooperBoss` / `CNPC_TrooperNeutral` /
   four boss tables / `CCitadelPlayerPawn` / `DamageEvent` / `HeroKilledEvent`, bucketed by `floor(tick / 64 / N)` with
   positions as `cell * 512 + vec` plus the frame origin.
3. **Objective fall times**: `match_info.objectives[].team_objective_id` is a number and the map asset publishes slot
   *names*; no published table maps one to the other. Until one is found, the objectives pane says all slots stand.
4. **A versioned page path** (`/v3/replay.html`) so the pak can pin a page version and a release is a pak bump instead
   of an instant change for everyone (see below).

## How to change something

Ask first: **is it the map, or is it the seam?**

| change | where | ships |
|---|---|---|
| trails, markers, panes, timeline, colours, copy, a new layer, a new tab | the page's repo | a push |
| the URL, the version token, the button's text or position, the panel, the Close sentinel | `panorama/…` here | a pak rebuild |

### A page change

Edit `replay.html` in the page's repo and push. Open it in a browser with `?m=<matchId>` and check it against a match
you know. It is one file, no build step.

If the change needs something new from the host — a different URL parameter, a different sentinel — bump `VERSION` in
`panorama/scripts/post_game/2d_poststats.js` so old pages are not served from a CEF cache, rebuild the pak, and say so
in the release notes.

### A pak change

```sh
CSDK=/path/to/Reduced_CSDK_12 python3 build.py      # ~10 s, prints the entry list it packed
```

Then back up the installed pak and copy the new one into place at the same number; the game reads paks at startup only:

```
<game>/game/citadel/addons/pakNN_dir.vpk
```

If the mod was installed through a mod manager, replace the manager's stored copy too, or the next toggle restores the
old file.

## Publishing

- GitHub release: attach `build/2DPOSTSTATS-built_dir.vpk`; the description is the top of the README.
- Mod sites that take a VPK: same file. Say in the description that the **view is a website** and that it needs an
  internet connection — the pak alone shows a button and an error card if the page cannot be reached.
- The page lives in its own repo and is served by GitHub Pages. That means every install depends on that URL: if it
  moves, every copy of this mod breaks at once. If the page ever needs to move, keep the old URL redirecting or publish
  a new pak, in that order.
