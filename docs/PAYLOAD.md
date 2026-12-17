# The `&g=` payload, version 3

What the pak puts in the panel URL, exactly, so the page can decode it. The version field is the first field of the payload
and it is now the literal `"3"`; a decoder written against v2 **rejects** a v3 payload on that field rather than
mis-reading it, which is the point of moving it (see "What v3 changed" at the end).

## Transport

`?g=<percent-encoded payload>` stays where it was, in the query of the board's own URL (`?v`, `?m`, `?you`, `?t`, `?g`,
then `&n` and sometimes `&r=1`). The payload is written by `boardPayload()` in
`panorama/scripts/post_game/2d_poststats.js` from `$.PS2DBoard`, which `2d_native.js` fills.

## Separators

| what | character | reserved? |
|---|---|---|
| fields | `~` | unreserved: `encodeURIComponent` leaves it alone |
| items inside a field (a row's parts, the band's values, the bucket dictionary, a source entry's numbers) | `.` | unreserved |
| entries (rows, souls-by-source entries) | `!` | unreserved |

so nothing in the payload needs percent-encoding except player names and bucket names (and the spaces inside a bucket
name, which cost three characters each: `Kill%20Assists`).

## Field order (twelve fields, fixed)

```
3                       version, the literal string "3"
match_id
duration_s
winning_team            "-1" when unknown (nobody stated a winner)
score0 / score1         "" when the record has no team_score
at                      the capture's own clock in ms (Date.now() at capture)
rows                    see below; "" is legal
band                    see below; "" is legal
sources                 see below; "" is legal
sourcesHead             the bucket dictionary, once for the match; "" is legal
len                     the payload's own length in characters, last
```

### rows

Twelve entries joined by `!`, each

```
slot.account.hero.net_worth.kills.deaths.assists.player_damage.objective_damage.player_healing.mvp_rank.name
```

— v1's eleven numbers in v1's order and v1's per-team slot numbering (0–5 team 0, 6–11 team 1), dot-joined.

### band

The team-0 soul lead at each stock graph column, integers joined by `.`, in column order left to right, **signed**:
negative means team 1 leads. 40 values on a current client, but nothing in the format assumes a count — take however many
arrive. EMPTY when nothing could be read (which is not the same as a level game).

Read from the souls graph in whichever shape the client draws it: two rows (the team view) are paired against the
scoreboard's two team totals; one row per player (the view this client actually uses) is summed per team by matching each
row's name to a player on the board. A row whose name matches nobody — or matches players on both teams — voids that
column rather than being placed on a team, and the last column's sums must land on the scoreboard's totals within 0.5 %
(minimum 50 souls) or the whole band is voided: that read is what proves the tooltip is this match's souls graph.

### sources and sourcesHead — the souls by source, with names

The stock panel's souls-by-source tooltip is a clock, then one row per source as **name, value, percent**, then the
player's total. Measured on a real match (2026-12-17 02:54): nine sources — Troopers, Kill Assists, Enemy Kills,
Objectives, Team Catch-Up, Haunts, Urn, Breakable Pickups, Denies — and the sets differ between players in the same match
(Urn and Trophy Collector appear only for the hero who has them), so the numbers alone could never be labelled.

`sourcesHead` is therefore **one dictionary of names for the match**, in first-seen order, joined by `.`:

```
sourcesHead = Troopers.Kill%20Assists.Enemy%20Kills.Objectives.Team%20Catch-Up.Haunts.Urn.Breakable%20Pickups.Denies
```

`sources` is one entry per player, joined by `!`, each `slot.b.b.b…` with **one element per dictionary name, in
dictionary order** — so element *i* after the slot is always the same source for every player:

```
sources = 0.13184.2762.1878.843.827.710...383!1.9723..3629....!…
```

A bucket this player does not have is an **empty element** (`0.13184..2762` means "no Kill Assists"), which is "no data"
as everywhere else and never a zero. An entry is exactly `1 + sourcesHead` elements long when the dictionary is non-empty;
when `sourcesHead` is `""` (the panel gave no names) each entry is `slot.` followed by the panel's own numbers in its own
order, which is what v2 did. A player the panel gave no buckets for is left out entirely: each entry names its own slot,
so a missing player costs that player and not the field.

Bucket names are escaped exactly like player names (next section), because they contain spaces, hyphens and — in
principle — any separator.

### len

`String(payload.length)` over the finished payload, its own digits included, so the page's check is the plain
`payload.length === Number(len)`. It is the last field, so a truncated URL is visible instead of silent.

## Escaping

A player name, and a bucket name, is `encodeURIComponent`'d and then `~` `!` `.` are escaped by hand to `%7E` `%21` `%2E`,
because those three are the separators and `encodeURIComponent` leaves all three alone. `%` is already `%25` by the time
the hand-escaping runs, so nothing is double-encoded. To read either back: un-escape those three, then
`decodeURIComponent`.

## Empty fields

`""` is a value, and it means "no data" — never zero, never "nothing happened". `score0`/`score1` are `""` when the record
carried no `team_score`; `band`, `sources` and `sourcesHead` are `""` when the graphs could not be read or gave no names;
inside `sources`, an **empty element** is a bucket that player has none of. `rows` would be `""` if no row were readable
(the reader emits no payload at all in that case, so the page will not see it in practice).

## What it costs

Measured by `tools/payload_roundtrip.js` over one twelve-row board:

| payload | raw | in the URL |
|---|---|---|
| v1, twelve rows | 679 | 965 |
| v2/v3, the same board, no band or sources | 686 | 686 |
| v3, plus 40 band columns and 12 players' souls by source with the nine-name dictionary | 1613 | 1621 |

The real twelve-row v1 capture measured 583 raw / 867 in the URL, a third of it punctuation. v1 spent 286 characters
being escaped on this board; v3 spends none on separators (the 8 characters above are the spaces inside bucket names).
The band and the souls by source ride along in the same payload because they are digits, dots and one small dictionary.

Every press logs one line to `console.log`:

```
[2DPS] g 1613 chars, url 1770 chars
```

`g` is the raw payload, `url` the whole string handed to `SetURL`. Nobody has measured that channel above 867 characters
and the title channel is about 4 KiB per message (`docs/PITFALLS.md`), so the URL may be capped too — which is what
`len` exists for, and why the number is printed on every press.

## How the band and the sources are read (and when they are not)

A stock graph column carries no value of its own: its numbers exist only in the tooltip that the column's `onmouseover`
opens. So `2d_native.js` reads them in a **second pass**, after the board is in hand: it switches the Graphs screen to
the souls graph in team mode, hovers the columns one at a time (one frame each), reads each tooltip, then switches to
Souls by Source, picks each player and reads their buckets and names at the last column, and finally puts the dropdown
back. That is a visible second or two on the Graphs screen, once per match — and **the graph is put back afterwards**: the
dropdown's label and the team/player view are read before anything is changed, a write happens only when the state
differs (`type: already "…"; not changed`), and every way out of the pass — a read, a failure, a wake cancelling it —
restores what the reader had (`type: restored "…"`). Without that the stock graph rebuilt on every `setSelected`, which is
what "the content vanishing and coming back three times" was.

**The band normally arrives on the first open.** The pass starts as soon as the scoreboard has been read, which is while
the post-game screen is just sitting there, before anyone presses anything — so by the time the reader presses, the band
and the souls by source are usually already in `$.PS2DBoard` and the first URL carries them. The page's own wheel plays
over the post-game screen, so the dropdown flips and the tooltips happen behind it and nobody sees them.

**And the reader has to be awake for that match at all.** The post-game page is re-used between matches and Panorama does
not re-run `2d_native.js` for the next one, so the reader arms itself per match: `CitadelMatchDetailsUpdated` (unhandled),
`CitadelPostGameSelectScreenIndex` (a page event, the way pak11 registers it, and asked for as an unhandled event too),
and one look a second at the page's own `PageVisible` class, which is the only one of the three that fires when an
already-loaded match is reopened. Each wake cancels any running chain and arms again, and logs
`waking for match <id> (<cause>)`.

**A re-open is the fallback, and there are two things a page can be missing.** The URL is built when the panel opens, so
whatever the pak reads afterwards is not in it. On the Career path that is *both* halves: the panel opens on a late match
id (real press, 2026-12-17 00:59:26) and the scoreboard only becomes readable a second later (00:59:27), with the graphs
pass a second after that. The page says what it is missing, in the same title vocabulary as `2DPS:MATCH` and `2DPS:CLOSE`:

```
2DPS:WANT:BOARD <match id>      I opened with an id and no usable &g=
2DPS:WANT:BAND  <match id>      I have the board; the band was not in the URL
```

Both are ignored when they name another match, when no page of ours is open on that match, when the URL it was given
already carried the thing it is asking for, and after one delivery for that match. Otherwise the pak watches and
re-opens the panel **exactly once**, with a freshly built URL — a new document with a fresh `&n`, which is what makes CEF
fetch it rather than reuse the copy it has.

**One reload per press, not one per request.** The two asks share one delivery: `st.delivered` is spent by whichever
happens first, and the watch waits — for the board to be in hand, and, when the board is the thing missing, for the graphs
pass to report that it is over — so the single reload carries the band too. If the pass never reports, the wait ends after
`GRAPH_WAIT_MS` (6 s) and the board is delivered alone. A reload that would carry nothing new is not made at all.

The pak tells itself whether there is anything to send with three clocks on the board object — `bandAt`, `sourcesAt` and
`graphsAt`. The first two are written when the pass gives its answer (`0` when it gave none); `graphsAt` is written on
*every* way out of the pass, including the ones that read nothing. None of them is in the payload.

## Every failure is the empty string

The pass writes `$.PS2DBoard.band` and `.sources` when it finishes. Every failure — no `#Graphs`, no columns, a tooltip
that does not parse, a column that does not answer, two team rows that cannot be told apart (a Street Brawl ends everyone
on one soul total) — voids that field rather than filling it. A band with one column missing is voided rather than
shortened, because the page draws it in column order and a dropped column would move every later one.

## The whole loop, in order

```
press                      the pak builds a URL from $.PS2DBoard; if the board is not in hand it says so once —
                           "the board is not in hand yet; this URL carries no board" — and the URL goes out without &g=
page loads, no &g          the page says 2DPS:WANT:BOARD <id>
pak arms a watch           and delivers nothing until there is something to carry
reader wakes               (event or PageVisible) reads the scoreboard, and the graphs pass runs behind the wheel
one re-open                the single delivery, with the board and, if they are ready, the band and souls by source
page loads, with &g        it skips its opening on &r=1 and draws the board the game gave it
```

Nothing in that chain can reload twice for one press: the delivery is one per match.

## What the page team should know about the re-open

- The delivery goes through the same path as the wrong-match repair, so its URL carries `&r=1` (and a fresh `&n`, and a
  `&g` rebuilt from the now-complete board, and `&m` built from the **id the page asked with**). The pak cannot
  distinguish a board delivery from a band delivery or from a repair in the URL; if the page needs to, that wants one
  more query flag, which is a one-line change here.
- The panel is deleted and recreated, so the page starts from scratch: its own state, scroll, selected tab, and its wheel
  if it plays one on every load. That is the cost of the guarantee, and it is why there is exactly one per match.
- Nothing else on the page changes: no `2DPS:CLOSE`, no re-registration, and the next press still toggles.

## Which graph the pass decided it was looking at, and why

The graph type is identified by **the graph's own last column**, not by the dropdown: its two rows are paired against the
scoreboard's two team soul totals and the pairing that fits within 0.5 % (minimum 50 souls) is the answer. `GetSelected`
does not answer on this client, so the dropdown is a convenience that is used when it does answer and never trusted as
evidence. If neither pairing fits, or both fit equally (a Street Brawl ends everyone on one soul total), the band is
voided rather than guessed.

The log says which it was, and whether the switch had a target at all:

```
[2NATIVE] dump: type switch: TypeDropDown found, setSelected(type_0) accepted, asTeam(true) accepted
[2NATIVE] the souls graph is showing: the last column pairs with the team totals (171451 / 170982 against 171452 / 170980)
[2NATIVE] band: the last column gave 9 rows (33:57 | Troopers | 12,070 | (33%) | …)
```

That middle line is the one that matters on a fresh client: a tooltip with nine named rows is the **player souls-by-source
shape**, not the team souls shape, so it means the graph never switched — and the line above it says whether the control
was found, which is the difference between a wrong id and a missing panel.

## What v3 changed from v2

Version 2 carried the souls by source as bare numbers, in the panel's own per-player order, with no names. Version 3 adds
`sourcesHead` — one dictionary of names for the match — and re-orders every player's numbers to match it, with an empty
element for a bucket that player has none of. Three things follow for a decoder:

1. There are twelve fields, not eleven, and `len` moved from index 10 to index 11.
2. `sources` entries may now contain empty elements; the count is `sourcesHead`'s count.
3. `sourcesHead` is escaped like a name and may be `""`, in which case `sources` is the old positional shape.
