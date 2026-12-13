# How 2D-POSTSTATS works

Three files, one of them the game's own page, and a website. This document is the mechanism; the traps at the end are
the ones that actually cost a round.

## 1. Where it attaches

Deadlock has exactly one post-game screen: `panorama/layout/post_game/citadel_db_page_post_game_new.xml`. It carries the
only match id the UI can read (`#MatchID`), and it is a **whole-file override** — Panorama has no plugin hooks, no
appending includes, and a nested `<include>` is a hard load failure. So a mod that wants a button there must own that
file, and exactly one pak can.

This pak therefore ships the shipped page, byte-identical, plus one block at the end:

```xml
<Panel id="PSOpen" class="PSOpen" hittest="true" onactivate="PSOpenPage()">
  <Label class="PSOpenLabel" text="2D POSTSTATS" hittest="false" />
</Panel>
<Panel id="PSView" class="PSView" hittest="true" />            <!-- empty: the CEF panel is created on demand -->
<Panel id="PSWait" class="PSWait" hittest="true" onactivate="PSClosePage()"> … </Panel>
```

plus two includes: the stylesheet above, and the script.

Everything native — the carousel, Play Again, the replay button, the commend notification, the footer bars — is
untouched. If this pak is removed, the page is the stock page again.

## 2. The button

`#PSOpen` is a page-level child, bottom right. It exists whether the match body has loaded or not, so it cannot be
missing because a panel elsewhere failed.

Pressing it runs `PSOpenPage()` → `PS2D.open()`:

1. `matchId()` walks the page for a panel whose id is `MatchID` and takes the first text that contains a match id
   (6–20 digits). The page fills that label asynchronously, so it is read at press time, never cached at load.
2. The url becomes `PAGE + "?v=" + VERSION + "&m=" + id`.
3. `#PSView` is made visible, a `CitadelHTMLPanel` is **created** inside it, and `SetURL` is called.

Pressing it again on the *same* match closes the view. Pressing it after the page switched to another match
**navigates**, because `st.id` no longer matches.

## 3. The panel lifecycle, and why it is lazy

```
open  : AddClass PSOn on #PSView  ->  $.CreatePanel("CitadelHTMLPanel", view, "PSPage")  ->  SetURL
close : DeleteAsync(0) on the panel  ->  RemoveClass PSOn  ->  clear url + id
```

The panel is **not** in the layout. That is deliberate and it was learned the hard way: a `CitadelHTMLPanel` is its own
rendering surface, and it kept painting while its ancestor was `visibility: collapse`. The first build left it in the
markup, so the replay came up on *every* open of the post-game screen, not just when asked. A panel that does not exist
cannot paint, so:

- while the view is closed, nothing of this mod is on screen anywhere;
- every open is a fresh page load, so no stale match, no stale clock.

The two subscriptions (`HTMLTitle`, `HTMLFinishRequest`) are registered on the panel when it is created; they retire
with it.

## 3a. The prefetch ping (added 2026-12-13)

`#PSPing` is a 2x2 `Image` at one percent opacity, sitting beside the button. It draws nothing. Its job is
that `Image.SetImage` makes **Panorama's own loader** issue one `GET`, which reaches
`http://127.0.0.1:47615/seen?m=<id>&n=<seq>` with no CEF involved — no CORS, no private-network preflight.
A refused connection on loopback fails immediately, so on a machine with nothing listening the request dies
and nothing else changes.

`watch()` looks for `#MatchID` on a 1.5 s timer for thirty seconds after the page loads, and `announce()`
fires once per match id. It exists because the panel is lazy: without it the download of this match would
only begin when the button is pressed, which is the one moment it is too late to help. With it, the local
companion is already fetching while the user reads the scoreboard.

Two details that are load-bearing:

- The panel must be **laid out**, not collapsed — a collapsed panel's image is never requested.
- The URL carries a sequence number, because Panorama caches images by url string: the same url twice is a
  cache hit and no request at all.

The page remains the only consumer of the data; the ping says *which match*, never *what to draw*.
See `docs/PLAN_COMPANION.md` and `docs/HANDOFF_LOCAL_PAGE.md`.

## 4. Two channels back from the page

| channel | direction | use |
|---|---|---|
| page title (`document.title`) | page → mod | **Close**. The page's own header button sets `2DPS:CLOSE`; the host's `HTMLTitle` handler compares the prefix and closes. The title arrives as the **second argument** of the handler, not as a property of the panel. |
| `HTMLFinishRequest` | page → mod | the request completed: hide the wait card, log it |

There is no channel the other way beyond the URL. The page needs nothing else from the game.

## 5. Loading, and when it fails

A CEF page is blank until it loads, and a blank screen reads as a broken mod. So on open the wait card shows over the
view — `REACHING THE REPLAY PROVIDER · CLICK HERE TO GO BACK` — and is removed by `HTMLFinishRequest`, or by a 9 s
timeout that also logs the url. The card is a **sibling after** `#PSView`, not a child, so it paints over a page the
script created after the layout was built.

## 6. The URL contract

```
https://greamos.github.io/deadlock-postgame-map/replay.html?v=3&m=<matchId>
```

- `m=` the match. **In the query, not the fragment.** `?v=3#m=A` → `?v=3#m=B` is a same-document navigation: the page
  is not reloaded, `hashchange` fires, and the old match keeps playing. That was a live bug. `?m=` is a new document.
- `v=` cache-busting, and a place to pin the page contract. Bump it when the page expects something new from the host.
- `t=900` / `t=15:00` (optional) opens the page paused at that second. Handy for screenshots; not used by the mod yet.

The page belongs to its own repo (`Greamos/deadlock-postgame-map`). Nothing about it is versioned inside this pak.

## 7. The traps, in the order they bit

1. **A CEF panel keeps painting under a collapsed parent.** Leave it out of the layout; create it on demand.
2. **A changed fragment does not reload the document.** Put state that must reload into the query.
3. **`HTMLTitle` hands the title in as the second argument.** `panel.title` is not it.
4. **Two chrome layers overlap.** The first build drew a 30 px bar over the page's top edge, on top of the page's own
   header. The page owns its chrome; the mod draws none.
5. **One owner per layout path.** pak priority is folder order, then ascending number — lower wins. Two mods that both
   override the post-game page are not merged; one wins and the other's feature disappears.
6. **The match id only exists on the post-game page.** No HUD script is given one, so there is no in-match entry point
   for this design.
7. **`CitadelHTMLPanel`, not `HTML`.** The panel type is the one from `client.dll`; `CitadelHTMLPanel` in XML, or
   `$.CreatePanel("CitadelHTMLPanel", …)` from script.
