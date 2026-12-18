// 2D-POSTSTATS — the host, and the only code this mod ships.
//
// It draws nothing. The view is the hosted page; this file's job is to know which match is on the post-game page, put
// that match in the URL, and create or destroy one CEF panel. Everything the map is — art, projection, trails, hero
// icons, panes, timeline, copy, its own Close button — is the page, so a change there is a deploy, never a pak.
//
// TWO BOARDS, ONE PANEL. There are two designs published against this contract (see DESIGNS below): ours, on the
// bottom-right button, and Sage's tracker, on the bottom-left one. Both are the same kind of thing to this file — an
// https document that reads ?m= and says which match it drew — so the second one is a second URL, not a second
// browser. Pressing one while the other is up REPLACES the document; pressing the same one again closes.
//
// TWO RULES THIS FILE EXISTS FOR, both learned live:
//   1. THE PANEL IS CREATED ON OPEN AND DELETED ON CLOSE. A CEF surface is its own texture and kept painting under a
//      collapsed parent, so the map came up on every open of the post-game screen. A panel that does not exist cannot
//      paint: with the view closed, the native page is what is on screen, everywhere, until the button is pressed.
//   2. THE MATCH GOES IN THE QUERY. Changing only a fragment (#m=) is a same-document navigation: nothing reloads and
//      the old match stays up with its old clock. ?m= is a new document.

var PS2D = (function () {
	"use strict";

	// THE ?v IS A CACHE BUSTER, NOT A VERSION. CEF keeps the page it last loaded, so without a changing query the
	// panel keeps showing whatever was published the first time it opened - the page gets better and the game never
	// sees it. Bump this integer with every publish of replay.html.
	// No query here: the URL is built once, below, from DESIGNS[src] + VERSION + the match + who you are. A query
	// written into the constant and a query appended afterwards produce "?v=1?v=2", which parses by luck.

// WHO YOU ARE, from the engine. The page can open on the local player only if something names him, and the record
// carries account ids, not "you". SteamID64 minus the individual-account base is the Deadlock account id. Every step
// is guarded: on a build that does not expose GetLocalPlayerInfo this returns "" and the page uses its own stored
// setting instead, so nothing breaks by trying.
function localAccountId(){
	try {
		var info = null;
		if (typeof Game !== "undefined" && Game.GetLocalPlayerInfo) info = Game.GetLocalPlayerInfo();
		var sid = info && (info.player_steam_id || info.steam_id || info.xuid);
		if (!sid && typeof Game !== "undefined" && Game.GetLocalPlayerID) sid = Game.GetLocalPlayerID();
		var n = Number(sid);
		if (!isFinite(n) || n <= 0) return "";
		if (n > 76561197960265728) n = n - 76561197960265728;   // a SteamID64, not an account id
		return String(n);
	} catch (e) { return ""; }
}
	// THE BOARDS, one document each. Both are https pages that satisfy the contract this pak needs to treat a page as
	// a skin at all (docs/INTEGRATION_SKIN_SWAP.md §4): they read ?m=, name the match they drew in
	// document.title = "2DPS:MATCH <id>" so a stale document can be detected and repaired, and send "2DPS:CLOSE" from
	// their own Close button. A page that cannot do those three things cannot be offered here, because the swappable
	// thing would be a page the pak cannot see or undo.
	//
	// The single panel below holds ONE document, so a second board is a different URL in the same panel, never a
	// second browser: a CEF surface is its own texture and two of them cost two of everything.
	var DESIGNS = [
		"https://greamos.github.io/deadlock-postgame-map/replay.html",          // 0 — ours: the map, the timeline, the pane
		"https://absolutesage.github.io/deadlock-postgame-map/design/tracker/"  // 1 — Sage's: the tracker he published
	];
	/* THE PAGE'S CONTRACT NUMBER. It is not a cache buster any more (that is `nonce` below) — it says which page this
	   pak was built against, and a contract change still moves it so an old document can never be paired with a new pak.

	   WHY THE NONCE IS ALWAYS SENT NOW. GitHub Pages serves every file with `cache-control: max-age=600` and offers no
	   way to change it, so a page change published on the hour was invisible in game for up to ten minutes unless the
	   pak moved VERSION and forced CEF to ask for a document it had never seen — a pak rebuild for a CSS fix, which is
	   the trade this project made twice before writing it down. Instead every press now opens a URL with one more
	   character on it, so the document is always fetched fresh (67 KB, one round trip), while the page's own scripts
	   keep their `?v=` and stay cached: a change to page.js or replay.css is still busted by those numbers in
	   replay.html, and nothing else needs to move. What used to be prevention-for-a-repair is now prevention always,
	   and the cost is one document request per press. */
	var VERSION = "188";
	var WAIT_MS = 9000;    // a CEF request unfinished by now is not coming; say so instead of showing a blank screen
	var CLOSE_TITLE = "2DPS:CLOSE";
	/* THE PAGE'S ONE CHANNEL BACK IS ITS TITLE, so a request has to be a title as well. Two of them, and between them they
	   are the whole of what a page can be missing:

	     `2DPS:WANT:BOARD <id>`  "I opened with a match id and no usable &g= — the pak had not read the board yet"
	     `2DPS:WANT:BAND  <id>`  "I have the board; the band was not in the URL and I am still up"

	   WHY A REQUEST IS NEEDED AT ALL. The URL is built once, when the panel opens, and the panels it should carry are read
	   afterwards: on the Career path the panel opens on a late match id (00:59:26, the first real press) and the scoreboard
	   only becomes readable a second later (00:59:27), with the graphs pass a second after that. So the URL the page holds
	   can be missing either, and the page knows which. It is the only thing that can say so, and its title is the only word
	   it has. Both requests are answered by ONE re-open when there is something to carry — never two reloads for one press;
	   see the delivery block below. */
	var WANT_BOARD = "2DPS:WANT:BOARD";
	var WANT_BAND = "2DPS:WANT:BAND";
	/* THE THIRD REQUEST, and it is the one that carries a whole menu. `2DPS:WANT:GRAPHS <id>` is answered with ONE
	   `#gs=<key>:<payload>` fragment per graph type, as each type is read — see "THE GRAPHS" below for the string. The
	   page asks once, after it has the board, and applies each series to the document it already has. */
	var WANT_GRAPHS = "2DPS:WANT:GRAPHS";
	var GRAPH_POLL = 0.25;   // seconds between looks at the shared graphs while a stream is running
	var GRAPH_TRIES = 1200;  // 300 s at GRAPH_POLL. The old 240 (60 s, commented "the whole menu is ~20-35 s of
	                         // hovers") died at 03:34:35 with 8 of 17 series sent while the pass was still reading
	                         // (measured 2026-12-18: pass end 03:35:53, 17 of 17 in hand) — 9 series never reached
	                         // the page. Same budget as the delivery watch; a moved-on page still ends it early.

	var DELIVERY_POLL = 0.25;  // seconds between looks at the shared board while a request is armed
	var DELIVERY_TRIES = 1200; // 300 s at DELIVERY_POLL. The band is stamped into $.PS2DBoard when the graphs pass
	                         // ENDS, and that pass takes ~3 min on this client (measured 2026-12-18: pass start
	                         // 03:25:46, 15 of 17 types by 03:28:10) — the old 80 tries (20 s, commented "longer
	                         // than a graphs pass takes") died before the band existed, so every band ask timed
	                         // out with "never arrived". Still bounded: a page that moves on ends the watch early.
	var GRAPH_WAIT_MS = 6000;  // how long a board delivery waits for the graphs pass, so one reload carries both
	// WHICH BOARD AN AUTOMATIC OPEN LANDS ON. Three paths reopen without a press: the id arriving late (watch), the
	// engine naming a different match (onNamed), and the repair after the page reports the wrong match (noteShown).
	// They all open OURS. They used to pass `st.src` — the board last pressed — so one press on Sage's button made
	// every later automatic reopen put his page on screen: a site opening itself, which is not something a corner
	// button should be able to cause. A press is now the only way into his board, and `st.src` is kept for the toggle
	// alone, so pressing the same button twice still closes whatever is up.
	var AUTO_SRC = 0;

	// THE LOCAL COMPANION (docs/PLAN_COMPANION.md). Optional by design: nothing on screen changes if it is not
	// running, and the page itself decides whether to read from it. This file only tells it, as early as possible,
	// which match the post-game screen is showing — the download then happens while the user is reading the
	// scoreboard instead of after the press.
	var LOCAL = "http://127.0.0.1:47615";
	var nonce = { seq: 0 };
	var PING_FIRST = 1.5;  // seconds before the first look: the match body has not loaded at layout time
	var PING_TRIES = 20;   // 30 s of looking, which is how long a cold post-game screen can take to name its match
	// The retry-card escape hatch in watch() opens the map by itself when Valve's failure card is up.
	// Owner decision 2026-12-18 (morning): never auto-open — the bottom-right button is the only way in.
	// Owner decision 2026-12-18 (evening), reversed: auto-open on the retry card again — he was getting
	// stuck on the game's black wait screen when Valve throttled match details, and earlier builds used
	// to open the map by themselves there. The button still works everywhere else.
	var AUTO_OPEN = true;

	var root = null;
	var ui = { open: null, view: null, wait: null, page: null, ping: null };
	// `fixed` is one entry per (asked, reported) match pair: the page may be reopened once to correct a wrong
	// document, never in a loop. See noteShown().
	// `auto` is the same one-shot idea for the page's own failure card: a throttled page is opened on once, and that
	// is the end of it for this page lifetime. See failureCard().
	// `boardInUrl` / `bandInUrl` are the match whose URL already carried that, so a request for it is answered with "you
	// have it" instead of a reload that changes nothing.
	// `delivered` is ONE re-open per match, ever, across both kinds: a delivery that fails must not become a loop, two
	// kinds of request must not become two reloads, and a page that asks again after it was answered must be told so.
	// `watch` is the match a delivery watch is already running for, and `watchKind` what asked for it (for the log line),
	// so a page that says the same thing twice does not stack two watches.
	// `gsent` is one entry per (match, series key) already handed over, `gmatch`/`gwatch` the stream that is running and
	// `gcount`/`gchars` what it has sent — the graphs are one fragment per type, so unlike the board they are not a
	// one-delivery-per-match thing.
	var st = { url: "", id: "", src: 0, open: false, timer: null, fixed: {}, auto: false,
		boardInUrl: "", bandInUrl: "", delivered: {}, watch: "", watchKind: "",
		gsent: {}, gmatch: "", gwatch: false, gcount: 0, gchars: 0 };
	var ping = { seq: 0, match: "" };

	function ok(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
	function log(msg) { $.Msg("[2DPS] " + msg); }
	function find(id) {
		if (!ok(root)) return null;
		var hit = root.FindChildTraverse(id);
		return ok(hit) ? hit : null;
	}

	// THE PAGE, NOT WHEREVER THIS SCRIPT WAS INCLUDED. Standalone, the context panel *is* the post-game page.
	// Merged, QOLLOCK owns that page and mounts our panels through `2d_host.xml`, so the context panel here is the
	// host and everything this file looks for by id — #MatchID for a past match's id, #RetryButton for the page's
	// own failure card — is one level above it. Walking to the page type costs nothing, is correct in both builds,
	// and is the same lookup `2d_native.js` already does for the same reason.
	function page() {
		var panel = $.GetContextPanel();
		var depth = 0;
		while (ok(panel) && panel.paneltype !== "CitadelPostGameNew" && depth < 8) {
			var parent = panel.GetParent ? panel.GetParent() : null;
			if (!ok(parent) || parent === panel) break;
			panel = parent;
			depth++;
		}
		return ok(panel) ? panel : $.GetContextPanel();
	}

	function bind() {
		root = page();
		ui.open = find("PSOpen");
		ui.view = find("PSView");
		ui.wait = find("PSWait");
		// Not part of the missing-panel check: without it there is simply no prefetch, which is not a broken mod.
		ui.ping = find("PSPing");
		if (!ok(ui.open) || !ok(ui.view) || !ok(ui.wait)) {
			log("missing panels (open=" + ok(ui.open) + " view=" + ok(ui.view) + " wait=" + ok(ui.wait) + ")");
			return false;
		}
		// BELT AND BRACES FOR THE MOUNTED BUILD. The layout says `onactivate="PSOpenPage()"`, and standalone that name
		// resolves in the page's own script scope. When QOLLOCK's page mounts these panels at run time the scope is the
		// host's instead, and an unresolved handler is a button that silently does nothing — the worst kind of bug,
		// because the panel is there and the log is clean. `SetPanelEvent` REPLACES the attribute handler rather than
		// adding a second one, so a press is still exactly one open either way.
		try {
			var sage = find("PSSage");
			ui.open.SetPanelEvent("onactivate", function () { PSOpenPage(); });
			if (ok(sage)) sage.SetPanelEvent("onactivate", function () { PSSagePage(); });
			ui.wait.SetPanelEvent("onactivate", function () { PSClosePage(); });
		} catch (e) {
			log("could not bind the buttons from script: " + (e && e.message ? e.message : e));
		}
		return true;
	}

	// One GET, issued by Panorama's own image loader rather than by CEF: no CORS, no private-network preflight, and it
	// works whether or not a panel has been opened. The sequence number is not decoration — Panorama caches image urls
	// by string, so the same url twice is a cache hit and no request at all.
	// `&you=` rides along: the helper learns whose match history to keep warm from it, and a fresh install has no other
	// way to be told. An older helper ignores a parameter it does not read.
	function announce(id) {
		// The local companion (127.0.0.1:47615) was retired 2026-12-16 — the /seen ping hit a closed port.
		// The page pings the box itself (pingLocal: POST /salt + GET /seen), so only the dedupe bookkeeping stays.
		if (!id || id === ping.match) return;
		ping.match = id;
	}

	// THE BOARD IN THE QUERY, when the game's own scoreboard has been read for this match.
	//
	// `2d_native.js` walks the post-game panels and leaves the result in `$.PS2DBoard` — the one thing Panorama lets two
	// scripts in one layout share (FINDINGS §20). This packs it for the URL, because the URL is the only channel the
	// page has: ~1.3 KB a match with the band and the souls by source in it (~700 characters without them) against the
	// 2.8 KB of the pak's own JSON, since a row is eleven numbers and a name and no key is repeated 12 times. The page
	// decodes it into the document shape it already draws, so the board, the table, the player tab and the versus tab
	// read the game's own numbers immediately and the box's parse replaces them when it lands.
	//
	// WHY NOT A SEPARATE MESSAGE. A CEF panel gives the host exactly one channel back (the title) and no channel in.
	// `SetURL` is the in-channel, so the payload that has to reach the page travels in it; a nonce, a match and a
	// capture are all just query, and the page reads `?v`, `?m`, `?you`, `?t` and now `?g` by the same rule.
	//
	// WHAT v1 WAS, KEPT HERE SO THE DIFF IS LEGIBLE. Version 1 emitted
	//     ["1", match_id, duration_s, winning_team, score0, score1, at, rows.join(";")].join("~")
	// with each row's eleven numbers and its name joined by "," — eight fields, no band, no souls by source, and no length.
	// Two things were wrong with it. The smaller one is that it could not say how long it was, so a URL truncated by the
	// channel looked exactly like a complete one that happened to be short. The larger one is the separators: "," and ";"
	// are NOT unreserved in a URI, so `encodeURIComponent` spells every one of them as three characters (%2C, %3B). In the
	// measured twelve-row capture that was 583 characters raw becoming 867 in the URL — 284 characters of punctuation, a
	// third of the whole thing, spent on separators the page could have spelled in one byte each.
	//
	// WHY THE SEPARATORS ARE UNRESERVED, AND THE NUMBER THAT PROVES IT. Version 2 joins fields with "~", items inside a
	// field with "." and rows with "!" — all three are unreserved, so `encodeURIComponent` leaves them exactly as they are
	// and the commas that v1 spent a third of its 867 characters on do not exist at all: no comma is emitted anywhere,
	// because a row is now "slot.account.hero.…" rather than "slot,account,hero,…". Measured by
	// `tools/payload_roundtrip.js` over one twelve-row board under both shapes: those rows cost v1 679 raw characters and
	// 965 in the URL, and v2 685 raw and 685 in the URL — 280 fewer, with the 286 characters v1 spent on escaping down to
	// none. The band and the souls by source then ride along in that same payload, 1344 raw and 1344 in the URL, because
	// they are digits and dots and nothing else. (The 583/867 above is the real twelve-row capture; this is the same
	// board under both shapes, which is the only comparison where the separators are the only thing that changed.)
	//
	// THE NAME IS THE ONE FREE TEXT, so it is percent-encoded and then "~", "!" and "." are escaped by hand (%7E, %21,
	// %2E): `encodeURIComponent` leaves all three alone, and all three separate something here.
	//
	// WHAT v3 ADDED, AND WHY THE VERSION MOVED. The souls-by-source panel names its rows ("Troopers", "Kill Assists", …)
	// and the names are not the same set for two players in one match — Urn, Trophy Collector and Cultist Sacrifice appear
	// only for the hero who has them — so the numbers alone could never be labelled. Version 3 carries one dictionary of
	// names for the match, `sourcesHead`, dotted and escaped like any other free text, and aligns every player's numbers to
	// it: element `i` of a `sources` entry is `sourcesHead`'s name `i` or EMPTY, and empty means that player has no such
	// bucket. That is a contract change — a decoder written against v2 would read `sourcesHead` as the length — so the
	// version is the literal "3" and a v2 decoder rejects the payload instead of mis-reading it.
	function boardPayload(id) {
		var board = null;
		try { board = $.PS2DBoard || null; } catch (e) { board = null; }
		if (!board || !board.doc || !id || String(board.id) !== String(id)) return "";
		var mi = board.doc.match_info || {}, players = mi.players || [];
		if (!players.length) return "";
		/* THE SLOT IS NUMBERED HERE, NOT TRUSTED. `player_slot` is 0..11 in the provider's convention and this format
		   depends on that — the page reads a slot below 6 as the first team — but a document from the game's own
		   log carries 0..5 twice, once per team (`tools/capture_from_log.py` still does). Counting each team's rows
		   in the order they arrive is exact for either source, and it is the only numbering the twelve rows need. */
		var seen = [0, 0], rows = [];
		for (var i = 0; i < players.length; i++) {
			var p = players[i] || {};
			var team = num(p.team) === 1 ? 1 : 0;
			var slot = team * 6 + seen[team]++;
			if (slot > 11) continue;
			var name = "";
			if (p.personaname) {
				name = encodeURIComponent(String(p.personaname));
				// `%` is already %25 by now, so these three cannot be double-encoded.
				name = name.replace(/~/g, "%7E").replace(/!/g, "%21").replace(/\./g, "%2E");
			}
			// v1 joined these with ","; v2+ joins them with "." — eleven numbers and the name, in v1's order.
			// v4 inserts the build between mvp_rank and the name (the name stays last, the format's only free text).
			rows.push([
				slot, num(p.account_id), num(p.hero_id), num(p.net_worth), num(p.kills),
				num(p.deaths), num(p.assists), num(p.player_damage), num(p.objective_damage),
				num(p.player_healing), num(p.mvp_rank), itemsField(p), name
			].join("."));
		}
		var score = mi.team_score || [];
		var names = bucketNames(board.sources);
		// THE TWELVE FIELDS, IN THIS ORDER, AND THE PAGE MAY RELY ON IT:
		//   version, match_id, duration_s, winning_team, score0, score1, at, rows, band, sources, sourcesHead, len.
		// `""` is a legal value for score0/score1 (the record carried no team_score), for rows (nothing readable), for
		// band (not read), for sources (not read) and for sourcesHead (the panel gave no bucket names) — it means "no
		// data", never zero.
		var fields = [
			"4",
			num(mi.match_id || id),
			num(mi.duration_s),
			(mi.winning_team === null || mi.winning_team === undefined) ? "-1" : num(mi.winning_team),
			score.length === 2 ? num(score[0]) : "",
			score.length === 2 ? num(score[1]) : "",
			num(board.at),
			rows.join("!"),
			bandField(board.band),
			sourcesField(board.sources, names),
			sourcesHeadField(names)
		];
		var payload = fields.join("~");
		// THE LENGTH IS THE LAST FIELD AND IT COUNTS ITSELF, so that the page's check is the plain
		// `payload.length === len` — a URL truncated anywhere is one character short of what the payload claims and the
		// page can say so instead of drawing half a match. It cannot be computed in one pass, because its own digits are
		// part of the number it reports; three passes settle it, since one to four digits cannot move it twice.
		var len = "";
		for (var pass = 0; pass < 3; pass++) {
			var next = String(payload.length + 1 + len.length);
			if (next === len) break;
			len = next;
		}
		return payload + "~" + len;
	}

	function num(value) {
		var n = Number(value);
		return isFinite(n) ? Math.round(n) : 0;
	}

	// v4 row field 11: the build, comma-joined, from the capture side's p.items — numeric item ids when the
	// client exposes them, image name stems when it does not; empty when nothing read. Raw commas are safe:
	// the row splits on "." and the whole payload is URI-encoded once at URL build. ~ ! . are stripped
	// defensively because they would break the field structure.
	function itemsField(p) {
		var v = (p && p.items !== undefined && p.items !== null) ? String(p.items) : "";
		return v.replace(/~/g, "").replace(/!/g, "").replace(/\./g, "");
	}

	// THE BAND: the team-0 soul lead at each stock graph column, in column order, signed (negative: team 1 leads). Read by
	// `2d_native.js` from the souls graph; EMPTY when nothing could be read, which is not the same as a level game. The
	// number of columns is the client's business — 40 on a current one — so nothing here assumes a count. The capture
	// side keeps partial bands now: an unreadable column packs as an EMPTY element (never 0 — Number(null) is 0), so no
	// kept column shifts into another one's place.
	function bandField(band) {
		if (!band || !band.length) return "";
		var out = [];
		for (var i = 0; i < band.length; i++) {
			if (band[i] === null || band[i] === undefined) { out.push(""); continue; }
			var n = Number(band[i]);
			out.push(isFinite(n) ? String(Math.round(n)) : "");
		}
		return out.join(".");
	}

	// THE BUCKET NAMES, ONCE FOR THE MATCH. The souls-by-source panel's rows are (name, value, percent) triples, and the
	// names are not the same set for every player — "Urn", "Trophy Collector" and "Cultist Sacrifice" appear only for the
	// hero who has them, and the sets differ match to match — so a per-match dictionary is the only honest way to carry
	// them: one list of names, first-seen order, and every player's numbers aligned to it. The page labels a row by looking
	// up its position here; a player who does not have a bucket gets an EMPTY element in that position (see sourcesField),
	// which is the only marker the format needs and invents no number.
	function bucketNames(sources) {
		var out = [], seen = {}, i, r;
		if (!sources || !sources.length) return out;
		for (i = 0; i < sources.length; i++) {
			var rows = (sources[i] || {}).rows || [];
			for (r = 0; r < rows.length; r++) {
				var name = String(rows[r] && rows[r].name !== undefined && rows[r].name !== null ? rows[r].name : "");
				if (!name || seen[name]) continue;
				seen[name] = 1;
				out.push(name);
			}
		}
		return out;
	}

	// A bucket name is free text, so it is escaped exactly like a player's name: percent-encoded, then the three
	// separators by hand. "Kill Assists" travels as "Kill%20Assists", and a name containing "~" "!" or "." cannot break
	// the field it sits in.
	function nameField(name) {
		var text = encodeURIComponent(String(name === undefined || name === null ? "" : name));
		return text.replace(/~/g, "%7E").replace(/!/g, "%21").replace(/\./g, "%2E");
	}

	function sourcesHeadField(names) {
		if (!names || !names.length) return "";
		var out = [];
		for (var i = 0; i < names.length; i++) out.push(nameField(names[i]));
		return out.join(".");
	}

	// THE SOULS BY SOURCE: one entry per player, "slot.b.b.b…", one element per bucket in `names` order — so position 1
	// after the slot is always the same source for every player, and a bucket this player does not have is an EMPTY
	// element (".5..7"), which is "no data" as everywhere else and never a zero. An entry whose slot or numbers did not
	// survive is left out entirely: each entry names its own slot, so a missing player costs that player, not the field.
	// A board from before the names existed (only `buckets`, no `rows`) still encodes positionally, which is what v2 did.
	function sourcesField(sources, names) {
		if (!sources || !sources.length) return "";
		var out = [], i, b;
		for (i = 0; i < sources.length; i++) {
			var one = sources[i] || {}, rows = one.rows || [], buckets = one.buckets || [], parts = [];
			if (!rows.length && !buckets.length) continue;
			if (!rows.length) {
				// no names to align to: the old positional encoding, unchanged
				var positional = [String(Math.round(Number(one.slot))), false];
				for (b = 0; b < buckets.length; b++) {
					var pv = Number(buckets[b]);
					if (!isFinite(pv)) { positional[1] = true; break; }
					positional.push(String(Math.round(pv)));
				}
				if (!positional[1]) out.push(positional.join("."));
				continue;
			}
			parts.push(String(Math.round(Number(one.slot))));
			var bad = false;
			for (b = 0; b < names.length; b++) {
				var value = null;
				for (var r = 0; r < rows.length; r++) {
					if (String(rows[r].name || "") === names[b]) { value = Number(rows[r].value); break; }
				}
				if (value === null) { parts.push(""); continue; }   // this player has no such bucket: an empty element
				if (!isFinite(value)) { bad = true; break; }
				parts.push(String(Math.round(value)));
			}
			if (bad) continue;
			out.push(parts.join("."));
		}
		return out.join("!");
	}

	// ============================== THE GRAPHS: `#gs=<key>:<payload>` ==============================
	//
	// WHY THEY STREAM. The page draws seventeen graphs the post-game screen already has numbers for, and all seventeen do
	// not fit beside the board in `&g=`: seventeen types × forty columns × up to twelve rows is ~8 000 numbers. So they are
	// read and handed over ONE TYPE AT A TIME. The page asks once — `2DPS:WANT:GRAPHS <match id>` in its title — and every
	// type that lands is appended to the URL the panel is already holding, as its own fragment:
	//
	//     #gs=<key>:<payload>
	//
	// `<key>` is the series key from `GRAPH_TYPES` in `2d_native.js`, and there are seventeen of them in this order:
	// soulsCollected, soulsBySource, soulsPerMinute, kills, deaths, healing, laneStats, permanentBuffs, damageBreakdown,
	// damageDealtByType, healingByType, regenByType, damageToPlayers, damageFromPlayers, damageMitigatedBySource,
	// crowdControlDealt, crowdControlReceived. The first two are the two the page draws today and the two that arrive
	// first; `$.PS2DBoard.graphs.order` is the same list, so the page can say "6 of 17" before a single series has landed.
	//
	// THE CHANNEL IS THE ONE `#g=` ALREADY USES. `SetURL(<a URL that differs only after its #>)` is a same-document
	// navigation: nothing is fetched, no script restarts, `hashchange` fires, and the page applies the series to the
	// document already on screen. That is the whole difference between a crossfade and a blink, and it is why a series is
	// never delivered by reopening the panel.
	//
	// ONE GRAPH FRAGMENT AT A TIME, ON PURPOSE. The URL keeps the board's `#g=<payload>` and the CURRENT graph fragment:
	//
	//     <the URL the press built>#g=<board payload>#gs=<key>:<payload>
	//
	// Each new series REPLACES the `#gs=` part rather than stacking behind it. Stacking would grow the URL by 2–3 KB per
	// type over a channel nobody has measured (~4 KB is the measured ceiling of the *title*, not of `SetURL`), and would
	// leave the page re-parsing seventeen payloads on every fragment. Replacing keeps the whole menu inside ~5 KB, and the
	// page loses nothing: it applied the earlier series when they arrived, and nothing is reloaded.
	//
	// THE PAYLOAD — EVERY CHARACTER OF IT (v2: the series gained a unit, a scale, and its rows' names):
	//
	//     fields joined by "~", items inside a field by ".", entries by "!"
	//     free text (a label, a row name) is escaped like every name here: `encodeURIComponent`, then "~" "!" "." spelled
	//     %7E %21 %2E. No comma is emitted anywhere and no character needs escaping twice, so THE PAGE DECODES ONCE:
	//     `decodeURIComponent(<payload>)`, then split by "~", then by "!" and ".", and nothing else needs decoding. The URL
	//     is exactly as long as the number in the last field says.
	//
	//   1  version      "2"
	//   2  key          the series key, repeated from the fragment so a payload quoted in a log reads on its own
	//   3  engineId     the dropdown id the graph was selected by (`type_<n>` → n), or -1 when only the label named it
	//   4  label        the label as the screen shows it, escaped: "Souls%20by%20Source"
	//   5  kind         "pair"    two rows, the two teams (what the souls graph gives the band)
	//                   "named"   labelled categories ("Troopers", "Movement Slow", "Bullet Resist")
	//                   "players" one row per player, identified by the colour the row itself carries
	//   6  unit         the series' unit token: souls | soulsPerMin | health | damage | count | s | percent | ""
	//   7  scale        decimal places the tooltip printed — EVERY VALUE IS DIVIDED BY 10^scale BY THE PAGE.
	//                   "2.33s" travels as 233 with unit "s" and scale 2; "13,050" as 13050 with scale 0. Integer exchange
	//                   is what keeps ".", "!" and "~" free as separators, and the scale is what keeps "1.30s" printed as
	//                   "1.30s" rather than "1.3".
	//   8  names        the message's row-NAME dictionary, "!"-joined, first-seen order ("" when no row was named). A
	//                   name is free text and is escaped as above; the dictionary exists because the same ten names repeat
	//                   in all forty columns and in every entry's list would cost a third of the payload.
	//   9  colours      the message's COLOUR dictionary, "!"-joined: six hex digits where the row's inline colour parsed
	//                   ("rgb(194, 46, 46)" → "C22E2E"), else the colour text escaped like a name. Same reason: forty
	//                   columns × twelve rows would otherwise repeat one swatch 480 times.
	//  10  keys         one entry per row-key, "!"-joined, each "<ri>.<slot>.<hero>.<ci>": ri is 1-based into `names`
	//                   (0 = the row had no name), slot is the player's 0..11 slot or the team 0/1 of a pair (-1 when
	//                   nothing on this client names the row — "12 of 12 rows bare"), hero is `#HeroImage.heroid` or 0,
	//                   and ci is 1-based into `colours` (0 = the row carried no colour).
	//  11  times        one entry per column, "."-joined, in column order: the tooltip's own clock for that column, in
	//                   SECONDS (the "52:44" the page shows comes from here).
	//  12  series       one dotted list per row-key, "!"-joined in `keys` order, one value per COLUMN in column order.
	//                   An EMPTY element means that row had no value in that column — a player on zero is left out of the
	//                   tooltip entirely, and "no value" is not the same number as zero, so nothing invents one.
	//  13  total        the tooltip's own total, "."-joined integers: one number for a named series (27 015 → 27015), two
	//                   for a pair (team 0 then team 1), "" when the panel printed none.
	//  14  len          the whole payload's length in characters, digits, LAST: the page's check is `payload.length === len`,
	//                   so a payload truncated anywhere is one character short of what it claims and can be refused.
	//
	// A WORKED EXAMPLE, built from the owner's own client's Souls by Source tooltip at 32:39 — ten named rows and a total —
	// and PRINTED BY THE SHIPPED ENCODER (`graphPayload`, one column, so it is short enough to read; the live series has
	// forty columns and the same ten names, and is 40 × ~6 characters longer in the `series` field):
	//
	//   #gs=soulsBySource:2~soulsBySource~4~Souls%20by%20Source~named~souls~0~Troopers!Team%20Catch-Up!Objectives!Trophy%20Collector!Kill%20Assists!Breakable%20Pickups!Enemy%20Kills!Urn!Haunts!Denies~~1.-1.0.0!2.-1.0.0!3.-1.0.0!4.-1.0.0!5.-1.0.0!6.-1.0.0!7.-1.0.0!8.-1.0.0!9.-1.0.0!10.-1.0.0~1959~13050!3906!2689!2315!2063!1222!927!375!357!111~27015~327
	//
	// Read back, field by field: version 2; key soulsBySource; engine id 4 (`type_4`); label "Souls by Source"; kind
	// "named"; unit "souls"; scale 0; the ten names; NO colours (field 9 is empty, because a named category row carries no
	// swatch); ten row-keys, each "<name index>.-1.0.0" — no name index 0, slot -1 (nothing on this client names a
	// category row's slot), hero 0, colour index 0; ONE column time, 1959 s; ten value lists of one value each — Troopers
	// 13050, Team Catch-Up 3906, … Denies 111; total 27015; and 327, which is the length of the whole payload including
	// those three digits, so the page's check is `payload.length === 327`.
	//
	// AND A PLAYER ROW, which is the other shape: `keys` entries of the form "0.3.0.2" say "no row name, player slot 3, no
	// hero, the second colour in `colours`" — a series of `players`, on a client whose scoreboard names its players by
	// colour. The same row on a client whose scoreboard is bare (this one, tonight) is "0.-1.0.2": the colour is still
	// there to draw with, and the slot is honestly unknown rather than invented.
	//
	// WHAT THE PAGE SHOULD EXPECT, IN ORDER: soulsCollected and soulsBySource first (the two it draws today), then the rest
	// as they are read. A type the reader refused is never sent; the page learns which from `$.PS2DBoard.graphs.failed`,
	// and nothing is ever guessed — a series with a hole is a series the reader voids, so every entry that arrives is whole.

	// TWO HEX DIGITS OF A CHANNEL — the one place the decimal in "rgb(194, 46, 46)" becomes the hex the page draws.
	function pad2(n) {
		var value = Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
		var text = value.toString(16).toUpperCase();
		return text.length < 2 ? "0" + text : text;
	}

	// A row's inline colour as six hex digits — "rgb(194, 46, 46)" → "C22E2E" — or, when it is not an rgb()/hex colour,
	// the text escaped like a name. Hex is what makes the colour dictionary cheap: "RGB(194, 46, 46)" is 17 characters and
	// percent-encodes to 30; the six digits below are 6, are unreserved, and turn back into the same colour in CSS.
	function colourField(colour) {
		var text = String(colour === undefined || colour === null ? "" : colour);
		if (!text) return "";
		var hit = /^RGBA?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text);
		if (hit) return pad2(hit[1]) + pad2(hit[2]) + pad2(hit[3]);
		var six = /^#?([0-9A-Fa-f]{6})$/.exec(text);
		if (six) return six[1].toUpperCase();
		return nameField(text);
	}

	// ONE SERIES -> THE PAYLOAD ABOVE, or "" when there is nothing to send (no columns: a type the reader read nothing of).
	// The rows are transposed into one dotted list per row-key, which is the same shape `sources` already had: the values of
	// one row across the columns are a running total, so the page reads a series by walking one list.
	function graphPayload(series) {
		if (!series || !series.columns || !series.columns.length) return "";
		var names = [], colours = [], nameAt = {}, colourAt = {};
		var order = [], grid = {}, i, r;
		for (i = 0; i < series.columns.length; i++) {
			var rows = (series.columns[i] || {}).rows || [];
			for (r = 0; r < rows.length; r++) {
				var row = rows[r] || {}, name = String(row.name || ""), hex = row.color ? colourField(row.color) : "";
				if (name && !nameAt[name]) { names.push(name); nameAt[name] = names.length; }
				if (hex && !colourAt[hex]) { colours.push(hex); colourAt[hex] = colours.length; }
				var slot = row.slot === undefined || row.slot === null ? -1 : num(row.slot);
				var tag = (name ? nameAt[name] : 0) + "." + slot + "." + num(row.hero) + "." + (hex ? colourAt[hex] : 0);
				if (!grid[tag]) {
					grid[tag] = [];
					for (var back = 0; back < i; back++) grid[tag].push("");   // the columns before this row appeared
					order.push(tag);
				}
				grid[tag][i] = String(num(row.value));
			}
			// One value per row-key per column: a row that is absent from this column is an EMPTY element, never a zero.
			for (var k = 0; k < order.length; k++) {
				var list = grid[order[k]];
				while (list.length <= i) list.push("");
			}
		}
		var times = [], lists = [], escaped = [];
		for (i = 0; i < series.columns.length; i++) times.push(String(num(series.columns[i].t)));
		for (i = 0; i < order.length; i++) lists.push(grid[order[i]].join("."));
		for (i = 0; i < names.length; i++) escaped.push(nameField(names[i]));
		var total = "", at;
		if (series.total && series.total.length) {
			var parts = [];
			for (at = 0; at < series.total.length; at++) parts.push(String(num(series.total[at])));
			total = parts.join(".");
		}
		var engineId = series.engineId === undefined || series.engineId === null ? -1 : num(series.engineId);
		var payload = [
			"2",
			String(series.id || ""),
			engineId,
			nameField(series.label || ""),
			String(series.kind || ""),
			String(series.unit || ""),
			num(series.scale),
			escaped.join("!"),
			colours.join("!"),
			order.join("!"),
			times.join("."),
			lists.join("!"),
			total
		].join("~");
		// THE LENGTH COUNTS ITSELF, exactly as the board's does: the page's check is `payload.length === len`, and its own
		// digits are part of the number it reports, so three passes settle it (one to five digits cannot move it twice).
		var len = "";
		for (var pass = 0; pass < 3; pass++) {
			var next = String(payload.length + 1 + len.length);
			if (next === len) break;
			len = next;
		}
		return payload + "~" + len;
	}

	// The shared graphs, when they belong to this match. `2d_native.js` writes one entry per type as each finishes its
	// forty columns, which is the whole reason the delivery can be per type: the series are there to be taken, one at a time.
	function graphsOf(match) {
		var board = null;
		try { board = $.PS2DBoard || null; } catch (e) { return null; }
		if (!board || String(board.id) !== String(match)) return null;
		var graphs = board.graphs || null;
		return graphs && graphs.by ? graphs : null;
	}

	// THE NEXT SERIES TO SEND: the first in the reader's own order that has landed and has not been sent. Order matters, so
	// a key that has not arrived yet STOPS the walk — a later type never overtakes soulsCollected or soulsBySource. A type
	// the reader refused is spent: it is named once and skipped, because a curve with a hole is not data.
	function nextGraph(match, graphs) {
		var order = graphs.order || [], i;
		for (i = 0; i < order.length; i++) {
			var key = String(order[i]), tag = match + "|" + key;
			if (st.gsent[tag]) continue;
			if (graphs.by[key]) return { key: key, series: graphs.by[key] };
			if (graphs.failed && graphs.failed[key]) return { key: key, why: String(graphs.failed[key]) };
			if (graphs.at) return { key: key, why: "the pass ended without it" };
			return null;
		}
		return null;
	}

	// ONE SERIES, ONE FRAGMENT, ONE SAME-DOCUMENT NAVIGATION. The board's `#g=` stays in the URL; the previous graph
	// fragment is replaced, because the page has already applied it (see "ONE GRAPH FRAGMENT AT A TIME" above).
	function sendGraphFragment(match, key, payload) {
		if (!ok(ui.page) || !st.url) return false;
		var held = String(st.url).split("#gs=")[0];
		var target = held + "#gs=" + key + ":" + payload;
		try {
			ui.page.SetURL(target);
		} catch (e) {
			log("the graph fragment was refused: " + (e && e.message ? e.message : e));
			return false;
		}
		st.url = target;
		return true;
	}

	// The stream: one look every quarter second, one fragment per look, until the reader's order is spent. A quarter second
	// is the same cadence the board's delivery uses and is slower than a type takes to read (~1.5 s), so a fragment is
	// handed over within a quarter second of its series landing.
	function watchGraphs(match, tries) {
		if (!st.gwatch || st.gmatch !== match) return;
		if (!st.open || st.id !== match || st.src !== 0 || !ok(ui.page)) {
			st.gwatch = false;
			st.gmatch = "";
			log("the graphs for match " + match + " have nowhere to go: the page moved on");
			return;
		}
		var graphs = graphsOf(match);
		var next = graphs ? nextGraph(match, graphs) : null;
		if (next) {
			st.gsent[match + "|" + next.key] = 1;
			st.gcount = st.gcount + 1;
			if (next.why) {
				log("graphs " + st.gcount + ": " + next.key + " was not read (" + next.why + "); nothing to send for it");
			} else {
				var payload = graphPayload(next.series);
				if (!payload) {
					log("graphs " + st.gcount + ": " + next.key + " has no payload; nothing to send for it");
				} else if (!sendGraphFragment(match, next.key, payload)) {
					log("graphs " + st.gcount + ": " + next.key + " could not be sent over the fragment; the page keeps what it has");
					st.gwatch = false;
					st.gmatch = "";
					return;
				} else {
					st.gchars = st.gchars + payload.length;
					log("graphs " + st.gcount + " of " + (graphs.count || "?") + ": " + next.key + " (" + next.series.kind + ", " +
						next.series.columns.length + " column(s), " + payload.length + " chars) over #gs=" + next.key +
						":…, no reload");
				}
			}
			$.Schedule(GRAPH_POLL, function () { watchGraphs(match, tries - 1); });
			return;
		}
		// Nothing to send this look: either the pass is still reading the type it is on, or it is over and everything the
		// game could read has been handed over.
		if (graphs && graphs.at) {
			st.gwatch = false;
			st.gmatch = "";
			log("graphs for match " + match + " done: " + st.gcount + " fragment(s) sent" +
				(st.gchars ? ", " + st.gchars + " characters in all" : "") + "; the page has every series the game could read");
			return;
		}
		if (tries <= 0) {
			st.gwatch = false;
			st.gmatch = "";
			log("the graphs for match " + match + " never finished arriving; the page keeps the series it has");
			return;
		}
		$.Schedule(GRAPH_POLL, function () { watchGraphs(match, tries - 1); });
	}

	// `2DPS:WANT:GRAPHS <id>` from the page's title. Ignored when it names another match, when no page of ours is open on
	// it, and when a stream is already running — the same guards the board's request has, for the same reasons.
	function askGraphs(text) {
		var match = String(text === undefined || text === null ? "" : text).replace(/[^0-9]/g, "");
		if (!/^\d{6,20}$/.test(match)) {
			log("a graphs request came without a match id; ignoring it (" + String(text || "").trim() + ")");
			return;
		}
		var served = st.id || boardId();
		if (served !== match) {
			log("a graphs request for match " + match + " but " + (served || "no match") + " is the one served; ignoring it");
			return;
		}
		if (!st.open || st.src !== 0 || !ok(ui.page)) {
			log("a graphs request for match " + match + " while no page of ours is open on it; ignoring it");
			return;
		}
		if (st.gwatch && st.gmatch === match) {
			log("match " + match + ": a graphs stream is already running; not starting a second");
			return;
		}
		st.gwatch = true;
		st.gmatch = match;
		log("the page asked for the graphs of match " + match + "; one fragment per type, as each is read");
		watchGraphs(match, GRAPH_TRIES);
	}

	// WHICH TILE WAS PRESSED, when this page cannot name the match.	//
	// Valve's throttle leaves #MatchID empty, so every route to an id inside this page is empty too. The tiles on the
	// Career page carry no id and no handler — their click is native C++ — but they do carry their own text, and that
	// text names the match (duration and souls, resolved by the companion against the account's own history). The one
	// thing the game cannot tell anybody is which tile the pointer was on; the dashboard probe reports that, and this
	// is the press that makes it a click: it fires exactly when a page opens with no id, which is exactly the case that
	// used to show Valve's retry card with the wrong match behind it.
	function claimClick() {
		// Retired with the companion (2026-12-16): the /claim ping hit a closed port. The pressed tile now
		// reaches the URL as &t= from $.DPSPressedSpot (the dashboard probe), consumed in open().
		log("no match id: companion retired; the page asks the box itself");
	}

	// Look for the match id on a slow timer until it appears. The id is filled asynchronously with the match body, so
	// asking once at load would announce nothing; asking every frame would walk the panel tree every frame.
	function watch(tries) {
		if (!bind()) return;
		var id = matchId();
		if (id) {
			announce(id);
			// THE ID CAN ARRIVE AFTER THE PANEL IS UP. Valve throttles this page, so a press with no id opens the map
			// and the page asks which match; when the id turns up seconds later the panel is showing some other match
			// and must switch, or the view quietly lies about what it is drawing. open() navigates because st.id no
			// longer matches, and it still closes when the id is the same one.
			// A switch is not a press, so it lands on our board and never on Sage's (see AUTO_SRC).
			if (st.open && st.id !== id) open(AUTO_SRC);
			return;
		}
		// THE FAILURE CARD IS A PRESS THE USER CANNOT MAKE. Throttled, the page never fills #MatchID, so everything
		// above is a no-op and the screen sits on its retry card until the user finds our button in the corner. One
		// open is enough to spare them that: the panel opens with no match, which is the path a press with no id
		// already takes, and the page asks for one from there.
		//
		// Note what this deliberately does not do. It does not return, so the ping loop keeps its own schedule and the
		// slow probe above still catches an id that finally lands; and `st.auto` makes this one open per page
		// lifetime, not one per probe, so a user who closes the map on a throttled page has closed it — the next look
		// two seconds later does not reopen it. Nothing here fires when the card is absent.
		if (AUTO_OPEN && !st.auto && failureCard()) {
			st.auto = true;
			if (!st.open) {
				log("the game is throttling match details; opening the map instead of its retry card");
				open();
			}
		}
		if (tries <= 0) {
			// Still no id with the panel open: keep looking on a slow timer rather than giving up, because the id often
			// arrives a few seconds after the page draws. One probe every two seconds walks the tree, not the frame.
			// Between this branch and `st.auto` there is no other watch running: a card that appears later than the
			// 30 s of tries is not opened on by itself, and the button is still the way in.
			if (st.open && !st.id) $.Schedule(2.0, function () { watch(1); });
			return;
		}
		$.Schedule(PING_FIRST, function () { watch(tries - 1); });
	}

	// The match the page is showing. #MatchID is a Label the post-game page fills in (four copies, one per carousel
	// screen); the first one holding digits is the id. It is filled asynchronously, so this is asked at press time.
	//
	// AND THE ENGINE USUALLY SAYS IT FIRST. When a match's details are asked for, the client dispatches
	// `CitadelShowMatchDetails` with the match id to every Panorama context — which is how Deadlock-Custom-Match-History
	// opens a match by id in the other direction (`$.DispatchEvent` with the same name). That event arrives even when
	// Valve's throttle leaves every #MatchID empty, so it is the first answer and the label is the fallback.
	var named = { id: "", at: 0 };
	// The last tile pressed on a Career page, and when: hero|duration|souls|date|result. Passed to the page only when
	// nothing else named this match — and consumed by that one open, because the quantity here is a press, not a
	// period. A timer was the first draft and it was wrong both ways: a press that opened nothing (a tile that does
	// not navigate, or a panel closed with Esc before the page asked) left a spot lying around for a later open to
	// pick up, and the only thing standing between that and the wrong match was an arbitrary 120 s.
	//
	// One press, one open: `pressedSpot` is cleared the moment it is written into a URL. A second press sets a fresh
	// one, so clicking the wrong tile, closing, and clicking another simply replaces it. The window stays only as a
	// last guard against a press whose open arrived absurdly late.
	function sharedSpot() { try { return String(($.DPSPressedSpot || "") + ""); } catch (e) { return ""; } }
	function onNamed(id) {
		var text = String(id === undefined || id === null ? "" : id);
		if (!/^[1-9]\d{5,19}$/.test(text)) return;
		if (named.id === text) return;
		named.id = text;
		named.at = Date.now();
		log("the engine named match " + text + " (CitadelShowMatchDetails)");
		announce(text);
		// A panel already open on another match must switch: the label never said which match this was, so nothing
		// above would have noticed.
		// Same rule as watch(): the engine naming a match is not a press, so it opens our board.
		if (st.open && st.id !== text) open(AUTO_SRC);
	}
	try {
		$.RegisterForUnhandledEvent("CitadelShowMatchDetails", function (a, b) { onNamed(a !== undefined && a !== null ? a : b); });
		$.RegisterForUnhandledEvent("CitadelMatchDetailsUpdated", function (a, b) { onNamed(a !== undefined && a !== null ? a : b); });
		log("listening for the engine's own match id");
	} catch (e) {
		log("the engine's id event is not available here: " + (e && e.message ? e.message : e));
	}

	function matchId() {
		if (named.id) return named.id;
		// THE CAREER ROW'S OWN ID, when nothing else has named this page. The history script reads the id off the row
		// the person pressed and leaves it in Panorama's store; that is the whole reason a click on a past match used
		// to need the companion to say which row it was. Nothing is asked of the companion here — if the store answers,
		// this is the same id the row's own navigate call carried.
		// The last resort that needs nothing installed: the tile the reader pressed, whose own text the history script
		// left in the shared global. It is passed on to the page, which resolves it against the account's history.
		// Nothing is resolved here — this script has no business inventing an id.
		var found = "";
		function walk(panel, depth) {
			if (found || !ok(panel) || depth > 24) return;
			if (String(panel.id || "") === "MatchID") {
				var hit = /(\d{6,20})/.exec(String(panel.text || ""));
				if (hit) { found = hit[1]; return; }
			}
			var kids = panel.Children ? panel.Children() : [];
			for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
		}
		walk(root, 0);
		return found;
	}

	// THE PAGE'S OWN FAILURE CARD, and whether it is on screen. When Valve throttles match details the post-game page
	// stops trying and draws a card that says so instead of a scoreboard: a Panel class="AsyncFailureContainer"
	// holding a Label class="ErrorMsg" bound to {s:match_load_error} and a Button id="RetryButton" whose handler is
	// CitadelPostGameRetry. That card is the honest signal that this page will never name a match — a page that is
	// merely slow looks identical until it is not — so it is what this script watches for, by id, and never by a
	// timeout of our own invention.
	//
	// A HIDDEN CARD IS NOT A FAILURE. The button and its container can both sit in the tree while the scoreboard is
	// fine, so IsVisible() decides, and the class is asked of the button and then of its immediate ancestors because
	// the button may not carry it itself. Every call is guarded and a throw reads as "no card": a false negative only
	// costs the press the user was already going to make, while a false positive would throw the map over a page that
	// was working, which is the one outcome worth avoiding here. Measured 2026-12-18 evening: on this client the
	// button answers IsVisible() true even when the match loaded fine, so callers must also require that the page
	// has no match id — see open().
	function failureCard() {
		var button = find("RetryButton");
		if (!ok(button)) return false;
		try {
			if (button.IsVisible && !button.IsVisible()) return false;
		} catch (e) { return false; }
		var node = button;
		for (var i = 0; i < 4 && ok(node); i++) {
			try {
				if (node.BHasClass && node.BHasClass("AsyncFailureContainer")) return true;
			} catch (e) { return false; }
			try { node = node.GetParent ? node.GetParent() : null; } catch (e) { return false; }
		}
		return false;
	}

	// THE PAGE SAYS WHICH MATCH IT DREW, and this compares it with what was asked for.
	//
	// This is the check the per-open nonce cannot make. The nonce (the `&n=` in the URL) is what forces CEF to treat
	// every press as a document it has never seen, which is why a stale page cannot be served twice; but it is a
	// prevention, and a prevention that silently stopped working would look exactly like a map that is correct for
	// the previous match. The page names its id in the title once the record lands, so the claim is checkable.
	//
	// A mismatch closes and reopens ONCE with a fresh nonce, and is logged either way; `fixed` keeps that one retry
	// from becoming a loop, keyed by the pair rather than cleared on close, so a later open of another match is
	// still protected. The page's id is adopted when this script had none: that is the press-with-no-id case, where
	// the panel opens on purpose and the page finds the match by itself.
	function noteShown(id) {
		if (!id) return;
		if (!st.id) { st.id = id; log("the page named match " + id + " (this script had none)"); return; }
		if (id === st.id) return;
		var pair = st.id + ">" + id;
		if (st.fixed[pair]) {
			log("the page says match " + id + " but " + st.id + " was asked for; already reopened once, leaving it");
			return;
		}
		st.fixed[pair] = 1;
		log("the page drew match " + id + " while " + st.id + " was asked for: reopening once");
		st.id = "";
		open(AUTO_SRC, true);   // the repair: a URL CEF has never seen, on our board — a repair runs without a press
	}

	// THE BOARD AND THE BAND THE FIRST URL COULD NOT CARRY, delivered on request.
	//
	// WHY THIS IS NOT noteShown(). That function is the *wrong-match* repair: it compares the match the page says it drew
	// with the one that was asked for, and reopens once when they disagree. Here nothing disagrees — the document is the
	// right match and is simply older than the panels. What this reuses is the *path* that repair uses, `open(AUTO_SRC,
	// true)`, deliberately rather than conveniently: this file already records that `SetURL` on a panel that holds a
	// document is not guaranteed to navigate ("the same URL is certainly a no-op, and a hidden or half-torn one can be as
	// well"), which is why every open starts from a new panel. A second `SetURL` from the title handler would be exactly
	// the unreliable thing, and it would also skip the fresh `&n` (the only thing that makes CEF treat the document as
	// new), the wait card and its timeout, and the `st.url`/`st.id` bookkeeping that keeps the next press a toggle.
	//
	// TWO THINGS A PAGE CAN BE MISSING, ONE RELOAD. The board path is the Career tile: the panel opens on a late match id
	// (00:59:26 in the first real press) and the scoreboard only becomes readable a second later (00:59:27), so the URL
	// that was built could carry neither. The band is being read for another second after that. Two asks answered by two
	// reloads would be the page blinking twice for one press, so there is ONE delivery per match, served by one watch: it
	// waits until the board is in hand, and — when the board is the thing missing — until the graphs pass reports that it
	// is over, so the single reload carries the band too. If the pass never reports, the watch stops waiting after
	// GRAPH_WAIT_MS and delivers the board alone rather than leaving the reader on an empty board for ever. Whichever ask
	// arrives second finds the match in `st.delivered` and says nothing.
	function boardId() {
		var board = null;
		try { board = $.PS2DBoard || null; } catch (e) { return ""; }
		return board && board.id ? String(board.id) : "";
	}

	// Has the graphs pass reported that it is over for this match? `2d_native.js` stamps `graphsAt` on every way out of
	// the pass, including the ones that read nothing, so this distinguishes "still reading" from "read nothing" — which is
	// what lets the delivery wait for a band without waiting for ever.
	function graphsSettled(match) {
		var board = null;
		try { board = $.PS2DBoard || null; } catch (e) { return true; }
		if (!board || String(board.id) !== String(match)) return true;   // not this match's board: nothing to wait for
		var at = Number(board.graphsAt);
		return isFinite(at) && at > 0;
	}

	// What a URL built right now would carry, and whether that is new against the URL this host last served.
	function deliveryFor(match) {
		var payload = boardPayload(match);
		if (!payload) return null;
		var fields = payload.split("~");
		return {
			payload: payload,
			count: payload.length,
			board: fields[7] || "",
			band: fields[8] || "",
			// "the payload now HAS it, and the URL the page is holding did not" — both halves, because a field that is
			// still empty is not something to reload for. Getting this wrong is how a page gets reloaded to be told
			// what it already knew.
			freshBoard: !!fields[7] && String(st.boardInUrl) !== String(match),
			freshBand: !!fields[8] && String(st.bandInUrl) !== String(match)
		};
	}

	// Deliver when the reload would carry something the page has not got, and — if the board is what is missing — when the
	// graphs have finished or the wait for them is up.
	function deliveryReady(match, since) {
		var now = deliveryFor(match);
		if (!now) return false;                                  // no board in hand: a reload would carry nothing
		if (!now.freshBoard && !now.freshBand) return false;     // the page already has all of it
		if (now.freshBoard && !graphsSettled(match) && (Date.now() - since) < GRAPH_WAIT_MS) return false;
		return true;
	}

	function deliverNow(match, kind) {
		if (st.delivered[match]) return false;
		var now = deliveryFor(match);
		if (!now || (!now.freshBoard && !now.freshBand)) return false;
		if (!st.open || st.id !== match || st.src !== 0 || !ok(ui.page)) {
			log("the " + kind + " for match " + match + " has nowhere to go: the page moved on");
			return false;
		}
		st.delivered[match] = 1;
		log("delivering match " + match + " on the page's " + kind + " request: " +
			(now.freshBoard ? "the board (" + now.count + " chars)" : "no new board") + ", " +
			(now.freshBand ? (now.band ? now.band.split(".").length + " band columns" : "no band") : "no new band"));
		if (sendFragment(match)) return true;
		log("the fragment did not take; reopening the page with the " + kind + " in its URL instead");
		open(AUTO_SRC, true, false, match);
		return true;
	}

	// THE DELIVERY IS A FRAGMENT, NOT A RELOAD — and that is the whole difference between a crossfade and a blink.
	//
	// Until 2026-12-17 this answered `2DPS:WANT:BOARD` with `open(AUTO_SRC, true, false, match)`, a fresh panel and a
	// fresh `&n=`, i.e. a new document. Everything the page had was destroyed with the old one: the scoreboard it was
	// drawing, the panes, and the ghost layer the reveal keeps the outgoing values in. So the reader saw the page cut
	// to an empty shell and fill in a second or two later — the owner's screenshot — and the crossfade that was built
	// for exactly this case could never be seen, because a crossfade needs both sides in ONE document.
	//
	// A fragment is the channel that does not reload. `SetURL(<the URL it already holds> + "#g=<payload>")` is a
	// same-document navigation: nothing is fetched, no script restarts, `HTMLURLChanged` is not a reload, and the
	// page's own `hashchange` listener takes the board into the document that is already on screen. Three other mods
	// in this game push JSON through the same channel (`QOLLOCK`'s storage bridge, HPv2's store, Orange Track's
	// tracker; `docs/MOD_RULES.md` §Q5), which is where the confidence that CEF treats it as a same-document
	// navigation comes from.
	//
	// The reopen stays as the fallback, for the one case a fragment cannot serve: no `st.url` to append to, or a
	// `SetURL` that throws. And if some client does reload on the fragment after all, the page reads `g=` out of
	// `HASH`, hash included, so the board is on the FIRST frame of the new document instead of leaving a second empty
	// one. Nothing about this can make the reader wait longer than the reload it replaces.
	function sendFragment(match) {
		if (!ok(ui.page) || !st.url) return false;
		var now = deliveryFor(match);
		if (!now) return false;
		// THE URL SHAPE IS <base>?…&g=<query board>#g=<fragment board>#gs=<key>:<series>. A delivery that lands
		// after the graph stream has started (the band is stamped when the pass ends, minutes in) must not append
		// its #g= BEHIND the #gs= — the page reads the board fragment first — and must not drop the graph fragment
		// the page is showing. So: keep the current #gs=, drop any old #g=, write the new #g= in front of it.
		var url = String(st.url), gs = "", i = url.indexOf("#gs=");
		if (i >= 0) { gs = url.slice(i); url = url.slice(0, i); }
		var b = url.indexOf("#g=");
		if (b >= 0) url = url.slice(0, b);
		var frag = "#g=" + encodeURIComponent(now.payload);
		var target = url + frag + gs;
		try {
			ui.page.SetURL(target);
		} catch (e) {
			log("the fragment was refused: " + (e && e.message ? e.message : e));
			return false;
		}
		st.url = target;
		if (now.board) st.boardInUrl = String(match);
		if (now.band) st.bandInUrl = String(match);
		log("sent match " + match + " to the open page over the fragment: " + now.count + " chars, no reload");
		return true;
	}

	// The pass runs in Panorama in its own time, so the answer to a request is a look every quarter second: the two scripts
	// share a global and nothing else. Bounded, and it gives up quietly.
	function watchDelivery(match, kind, since, tries) {
		if (st.watch !== match) return;
		if (!st.open || st.id !== match || st.src !== 0) {
			st.watch = "";
			log("the " + kind + " watch for match " + match + " ended: the page moved on");
			return;
		}
		if (deliveryReady(match, since)) {
			st.watch = "";
			if (!deliverNow(match, kind)) log("the " + kind + " for match " + match + " could not be delivered");
			return;
		}
		// Nothing new will ever arrive: the page already has everything, and the graphs are done saying so.
		var now = deliveryFor(match);
		if (now && graphsSettled(match) && !now.freshBoard && !now.freshBand) {
			st.watch = "";
			log("match " + match + ": the URL already carried everything the board has; not reopening");
			return;
		}
		if (tries <= 0) {
			st.watch = "";
			log("the " + kind + " for match " + match + " never arrived; the page keeps the URL it has");
			return;
		}
		$.Schedule(DELIVERY_POLL, function () { watchDelivery(match, kind, since, tries - 1); });
	}

	// `2DPS:WANT:BOARD <id>` and `2DPS:WANT:BAND <id>` from the page's title. Ignored when it names another match (a page
	// of an older document talking to a host that has moved on), when no page of ours is open on that match, when the URL
	// it was given already carried what it is asking for, and after one delivery — those are what keep this from being a
	// loop.
	function askBoard(text) { ask("board", text); }
	function askBand(text) { ask("band", text); }

	function ask(kind, text) {
		var match = String(text === undefined || text === null ? "" : text).replace(/[^0-9]/g, "");
		if (!/^\d{6,20}$/.test(match)) {
			log("a " + kind + " request came without a match id; ignoring it (" + String(text || "").trim() + ")");
			return;
		}
		var served = st.id || boardId();
		if (served !== match) {
			log("a " + kind + " request for match " + match + " but " + (served || "no match") + " is the one served; ignoring it");
			return;
		}
		if (!st.open || st.src !== 0 || !ok(ui.page)) {
			log("a " + kind + " request for match " + match + " while no page of ours is open on it; ignoring it");
			return;
		}
		if (st.delivered[match]) {
			log("match " + match + ": one delivery is already spent; not reopening again");
			return;
		}
		if (kind === "board" && st.boardInUrl === match) {
			log("match " + match + ": the URL already carried the board, so there is nothing to send");
			return;
		}
		if (kind === "band" && st.bandInUrl === match) {
			log("match " + match + ": the URL already carried the band, so there is nothing to send");
			return;
		}
		if (st.watch === match) {
			log("match " + match + ": a delivery watch is already running for the " + st.watchKind + "; not starting a second");
			return;
		}
		st.watch = match;
		st.watchKind = kind;
		log("the page asked for the " + kind + " of match " + match + "; delivering once when there is something to carry");
		watchDelivery(match, kind, Date.now(), DELIVERY_TRIES);
	}

	function setWaiting(on) {
		if (!ok(ui.wait)) return;
		if (on) ui.wait.AddClass("PSWaiting");
		else ui.wait.RemoveClass("PSWaiting");
	}

	function clearTimer() {
		if (!st.timer) return;
		$.CancelScheduled(st.timer);
		st.timer = null;
	}

	// One panel, created when it is wanted. Its two subscriptions retire with it, which is why they are registered
	// here and not once at load.
	function ensurePage() {
		if (ok(ui.page)) return ui.page;
		// THE FOUR-ARROW PICTURE IN THE TOP-LEFT CORNER IS THE ENGINE'S, NOT OURS. A `CitadelHTMLPanel` is pannable by
		// design, and the engine draws its "mouse pan" cursor art over the page for it — the arrows the owner saw the
		// first time this panel was created inside the merged build's host. `mousepanningcursorsize: "0"` asks the panel
		// for a zero-size one, which is exactly what Orange Track does for the same reason (rank_tracker.js: NO_PAN).
		// Nothing else about the panel changes: same URL, same title channel, same lifetime.
		ui.page = $.CreatePanel("CitadelHTMLPanel", ui.view, "PSPage", { mousepanningcursorsize: "0" });
		if (!ok(ui.page)) { ui.page = null; return null; }
		$.RegisterEventHandler("HTMLTitle", ui.page, function (panel, title) {
			if (panel !== ui.page) return;
			var said = String(title || "");
			if (said.indexOf(CLOSE_TITLE) === 0) { close(); return; }
			// The page's own fault report. This script is the only thing on this screen that can reach console.log,
			// so a broken page that used to be a blank panel is now a line with the error and its line number.
			if (said.indexOf("2DPS-ERROR:") === 0 || said.indexOf("2DPS-REJECT:") === 0) {
				log("the page reported " + said);
				return;
			}
			// ITS TELEMETRY, WHICH IS NOT A FAULT. CEF size and dpr, the storage probe, the frame probe and the veil's
			// two lines used to arrive under the same `2DPS-ERROR:` prefix, so every healthy open wrote eight lines that
			// read like errors and a tab in a real browser was titled like one (the owner sent a screenshot of it). The
			// page says `2DPS:NOTE` now and this logs it as what it is.
			if (said.indexOf("2DPS:NOTE") === 0) {
				log("the page noted " + said.slice(9));
				return;
			}
			// THE PAGE ASKING FOR THE BAND ITS URL DID NOT CARRY. Checked before the match title because both start with
			// `2DPS:` and a request is the narrower pattern; see WANT_BAND above and askBand() below.
			if (said.indexOf(WANT_GRAPHS) === 0) { askGraphs(said.slice(WANT_GRAPHS.length)); return; }
			if (said.indexOf(WANT_BOARD) === 0) { askBoard(said.slice(WANT_BOARD.length)); return; }
			if (said.indexOf(WANT_BAND) === 0) { askBand(said.slice(WANT_BAND.length)); return; }
			var shown = /^2DPS:MATCH (\d{6,20})/.exec(said);
			if (shown) noteShown(shown[1]);
		});
		$.RegisterEventHandler("HTMLFinishRequest", ui.page, function (panel) {
			if (panel !== ui.page) return;
			clearTimer();
			setWaiting(false);
			log("page finished loading");
		});
		return ui.page;
	}

	function dropPage(cancelPass) {
		// CANCEL ANY RUNNING GRAPHS PASS when the page is really going away (close, the Esc paths) — NOT on
		// open()'s re-open dropPage, which would kill the very pass that feeds the open page (the 18:02 boot
		// proved reads work while the page is open). A pass left running after a close keeps hovering columns
		// every few frames, and each hover re-shows the stock tooltip over whatever screen the owner moved
		// to — the graph tooltip that painted bottom-right on the Career screen at 18:02:26. The cancel is
		// 2d_native.js's own wake-cancel path (it releases the pass's hover via unhover), shared through $.
		// Trade-off, recorded: graphDone is already stamped for this match, so its graphs are not re-read
		// this page life; the page falls back to provider/archive data and to the series already streamed.
		if (cancelPass) {
			try { if ($.PS2DCancelGraphsPass) $.PS2DCancelGraphsPass(); } catch (e) { /* no capture running */ }
		}
		// The leak hide and the tooltip hold belong to the page that is going away: restore both and stop
		// re-asserting. close(), the Esc path and every re-open all come through here, so one call site covers them.
		leakWatch(false);
		setLeakHidden(false);
		holdNativeTooltips(false);
		restoreHost();
		// A new document has nothing: the graph stream's bookkeeping belongs to the panel that is going away.
		st.gsent = {};
		st.gmatch = "";
		st.gwatch = false;
		st.gcount = 0;
		st.gchars = 0;
		if (!ok(ui.page)) { ui.page = null; }
		else {
			var doomed = ui.page;
			ui.page = null;
			try { doomed.DeleteAsync(0); } catch (e) { log("could not delete the page panel: " + (e && e.message ? e.message : e)); }
		}
		st.url = "";
		st.id = "";
	}

	// `src` picks the board (see DESIGNS): a press on the bottom-right button is ours, a press on the bottom-left one is
	// Sage's. Every path that reopens on purpose — a late id, the engine naming a different match, the repair below —
	// passes AUTO_SRC instead, because none of them is a press: an automatic reopen lands on our board, and Sage's page
	// appears only because someone pressed his button.
	// `manual` says a person pressed one of our two buttons, which is not a press on a Career tile: a spot left over from
	// an earlier tile must not ride that open, because the reader asked for a board and not for a match they clicked a
	// moment ago. Only the automatic paths — a late id, the engine naming a match, the repair — may carry a spot.
	// `forId` is the match a caller already knows, for the one path that must not re-derive it: the band delivery answers
	// a page that named its own match, and `matchId()` on a throttled page can return "" — which would rebuild the URL
	// without `&m=` and without `&g=` and navigate the map to nothing.
	// DIAGNOSTIC (owner request 2026-12-18, rewritten after the first sweep proved useless): the summary panel that
	// paints over our window lives OUTSIDE the post-game page subtree. The first version dumped every panel not
	// under the page root — 6001 lines naming the whole UI — because `p.visible !== false` let everything through
	// and `actualxpos`/`actualwidth` are not readable properties here (every line read `pos=, size=x`). This version
	// probes which position/size/visibility APIs answer on this client (one `diag: api` line per sweep), skips
	// hidden panels and the root's own ancestors, and logs only visible outside panels that overlap the page rect
	// when rects are readable. Set DIAG_PANELS to false to silence.
	var DIAG_PANELS = true;
	function diagOutsidePanels() {
		if (!DIAG_PANELS || !ok(root)) return;
		var top = $.GetContextPanel(), guard = 0, up = null;
		while (ok(top) && guard++ < 64) {
			try { up = top.GetParent ? top.GetParent() : null; } catch (e) { up = null; }
			if (!ok(up)) break;
			top = up;
		}
		// The root's own ancestors CONTAIN our page; they cannot paint over it, so they are not leaks.
		var ancestors = [], a = root, ag = 0;
		while (ok(a) && ag++ < 64) {
			ancestors.push(a);
			try { a = a.GetParent ? a.GetParent() : null; } catch (e) { a = null; }
		}
		function isAncestor(p) {
			for (var i = 0; i < ancestors.length; i++) if (ancestors[i] === p) return true;
			return false;
		}
		var seen = 0;
		function underRoot(p) {
			var q = p, g2 = 0, up2 = null;
			while (ok(q) && g2++ < 64) {
				if (q === root) return true;
				try { up2 = q.GetParent ? q.GetParent() : null; } catch (e) { up2 = null; }
				if (!ok(up2)) return false;
				q = up2;
			}
			return false;
		}
		function prop(p, name) {
			try { var v = p[name]; if (v !== undefined && v !== null && String(v) !== "") return String(v); } catch (e) { /* attribute below */ }
			try { return String(p.GetAttributeString ? p.GetAttributeString(name, "") : ""); } catch (e) { return ""; }
		}
		// Every candidate API is tried with try/catch; the `diag: api` line says which ones answered, so one boot
		// tells us what this client actually exposes instead of guessing property names again.
		function rectOf(p) {
			var r = { x: "", y: "", w: "", h: "", via: "" };
			try {
				var pos = p.GetPositionWithinWindow ? p.GetPositionWithinWindow() : null;
				if (pos && pos.length >= 2) { r.x = String(pos[0]); r.y = String(pos[1]); r.via = "GetPositionWithinWindow"; }
			} catch (e) { /* try the properties below */ }
			if (r.x === "") {
				try {
					if (p.actualxpos !== undefined && p.actualxpos !== null) {
						r.x = String(p.actualxpos); r.y = String(p.actualypos); r.via = "actualxpos";
					}
				} catch (e) {}
			}
			try {
				if (p.actuallayoutwidth !== undefined && p.actuallayoutwidth !== null) {
					r.w = String(p.actuallayoutwidth); r.h = String(p.actuallayoutheight);
					r.via += (r.via ? "+" : "") + "actuallayout";
				} else if (p.actualwidth !== undefined && p.actualwidth !== null) {
					r.w = String(p.actualwidth); r.h = String(p.actualheight);
					r.via += (r.via ? "+" : "") + "actualwh";
				} else if (p.contentwidth !== undefined && p.contentwidth !== null) {
					r.w = String(p.contentwidth); r.h = String(p.contentheight);
					r.via += (r.via ? "+" : "") + "contentwh";
				}
			} catch (e) {}
			return r;
		}
		function visibleOf(p) {
			try { if (p.BIsVisible) return { v: !!p.BIsVisible(), via: "BIsVisible" }; } catch (e) {}
			try { return { v: p.visible !== false, via: "visible" }; } catch (e) { return { v: true, via: "none" }; }
		}
		var pagePanel = ok(ui.page) ? ui.page : root;
		var pageRect = rectOf(pagePanel), pageVis = visibleOf(pagePanel);
		log("diag: api page rect " + pageRect.x + "," + pageRect.y + " " + pageRect.w + "x" + pageRect.h +
			" via " + (pageRect.via || "none") + "; visible via " + pageVis.via + "=" + pageVis.v);
		var hidden = 0, logged = 0, capped = false;
		function overlaps(r) {
			// No readable rects on either side: log the panel and let the owner's eyes judge, rather than stay silent.
			if (pageRect.w === "" || r.w === "" || pageRect.x === "" || r.x === "") return true;
			var px = Number(pageRect.x), py = Number(pageRect.y), pw = Number(pageRect.w), ph = Number(pageRect.h);
			var x = Number(r.x), y = Number(r.y), w = Number(r.w), h = Number(r.h);
			if (!isFinite(px) || !isFinite(py) || !isFinite(pw) || !isFinite(ph) ||
				!isFinite(x) || !isFinite(y) || !isFinite(w) || !isFinite(h)) return true;
			return x < px + pw && px < x + w && y < py + ph && py < y + h;
		}
		function walk(p, depth) {
			if (!ok(p)) return;
			if (seen > 20000) { capped = true; return; }
			seen++;
			var vis = visibleOf(p);
			if (!vis.v) { hidden++; }
			else if (!underRoot(p) && !isAncestor(p)) {
				var r = rectOf(p);
				var w = Number(r.w), h = Number(r.h), pw = Number(pageRect.w), ph = Number(pageRect.h);
				// A 0x0 panel paints nothing, and a panel the size of the whole page is a background or container
				// BEHIND it, not a leak over it — both only add noise (the first rewritten sweep still logged 3623
				// lines, most of them 0x0 or full-screen). Their children are still walked and logged on their own.
				var noise = (isFinite(w) && isFinite(h) && (w === 0 || h === 0)) ||
					(isFinite(w) && isFinite(h) && isFinite(pw) && isFinite(ph) && pw > 0 && ph > 0 && w * h >= 0.9 * pw * ph);
				if (!noise && overlaps(r)) {
					logged++;
					log("diag: outside depth=" + depth + " id=\"" + prop(p, "id") + "\" class=\"" + prop(p, "class") +
						"\" type=" + prop(p, "paneltype") + " pos=" + r.x + "," + r.y + " size=" + r.w + "x" + r.h +
						" text=\"" + prop(p, "text").slice(0, 60) + "\"" +
						" vis=" + vis.via + (r.via ? " rect=" + r.via : ""));
				}
			}
			var kids = [];
			try { kids = p.Children ? p.Children() : []; } catch (e) { kids = []; }
			for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
		}
		walk(top, 0);
		log("diag: outside sweep done, " + seen + " panels walked, " + hidden + " hidden skipped, " + logged +
			" visible outside panel(s) logged" + (capped ? " (CAP HIT)" : ""));
	}

	// THE BOTTOM-RIGHT LEAK, identified 2026-12-18 from the owner's screenshot plus the diag's text lines: the
	// native PostGameGraphTooltip (CitadelTooltipGraphPlayerNetWorth under TooltipManager, 483x236) sits visible
	// at the bottom right with the souls summary ("32:39", "Hidden King 219,209 (54%)", "Archmother 185,252
	// (46%)", "404,461") painted over our page. It is a tooltip, so the game can re-show it: while our page is
	// open we keep it hidden (re-asserted on every watch tick) and restore it when the page goes away, so the native
	// screen behaves normally again. Hidden by OPACITY, not visible — see setLeakHidden: this panel is the capture's
	// own graph tooltip, and visible=false makes every tooltip read refuse it.
	var LEAK_IDS = ["PostGameGraphTooltip"];
	var leakTimer = null;
	/* Panel refs are found once per page life (one full-tree walk) and then only written, so the 5 s watch is cheap.
	   found=false forces a re-walk on the next open in case the engine rebuilt the tree. */
	var nativeRefs = { tooltipManager: null, leak: null, host: null, hostNext: null, found: false };
	function findNativeRefs() {
		var top = $.GetContextPanel(), guard = 0, up = null;
		while (ok(top) && guard++ < 64) {
			try { up = top.GetParent ? top.GetParent() : null; } catch (e) { up = null; }
			if (!ok(up)) break;
			top = up;
		}
		function walk(p) {
			if (!ok(p)) return;
			var id = "";
			try { id = String(p.id || ""); } catch (e) {}
			if (id === "TooltipManager") nativeRefs.tooltipManager = p;
			if (LEAK_IDS.indexOf(id) >= 0) nativeRefs.leak = p;
			var kids = [];
			try { kids = p.Children ? p.Children() : []; } catch (e) { kids = []; }
			for (var i = 0; i < kids.length; i++) walk(kids[i]);
		}
		walk(top);
		try {
			nativeRefs.host = ok(ui.view) ? ui.view.GetParent() : null;
			/* Remember the host's ORIGINAL next sibling so dropPage can put the child order back — frontHost's
			   MoveChildAfter is only meant to last while our page is open; leaving it in place after close is a
			   prime suspect for the native post-game screen staying black after our page was used. */
			var host = nativeRefs.host;
			if (ok(host) && ok(root) && host.GetParent() === root && root.GetChildCount) {
				var n = root.GetChildCount();
				for (var i = 0; i < n; i++) {
					if (root.GetChild(i) === host && i + 1 < n) { nativeRefs.hostNext = root.GetChild(i + 1); break; }
				}
			}
		} catch (e) {}
		nativeRefs.found = true;
	}
	/* KEEP OUR PAGE IN FRONT (owner request 2026-12-18): the capture's native automation switches the post-game
	   screen's tabs and opens stock tooltips while it reads, and the owner sees those native screens flash around
	   our page. PSHost is a sibling of the native page children, so native content can paint over our CEF page:
	   move the host to the front of the page root and re-assert visibility on every watch tick. */
	function frontHost() {
		try {
			var host = nativeRefs.host;
			if (ok(host)) {
				/* WRITE ONLY ON CHANGE. visible=true on a panel that already is visible still dirties the subtree and
				   costs the CEF surface a repaint, and this runs on every watch tick — repainting a steady state is
				   the flicker the owner saw. A tick that finds everything already in place now writes nothing. */
				if (!host.visible) host.visible = true;
				if (ok(ui.view) && !ui.view.visible) ui.view.visible = true;
				if (ok(ui.page) && !ui.page.visible) ui.page.visible = true;
			}
			if (ok(host) && ok(root) && host.GetParent() === root) {
				var n = root.GetChildCount ? root.GetChildCount() : 0;
				if (n > 1 && root.GetChild(n - 1) !== host) root.MoveChildAfter(host, root.GetChild(n - 1));
			}
		} catch (e) { /* z-order is a nicety; the page still works */ }
	}

	/* Put the host back where it was before frontHost moved it to the front. Called from dropPage so close, Esc
	   and re-open all restore the native child order — without this the reorder persists after our page is gone
	   and is a prime suspect for the native post-game screen staying black after our page was used. */
	function restoreHost() {
		try {
			var host = nativeRefs.host, next = nativeRefs.hostNext;
			if (ok(host) && ok(root) && host.GetParent() === root && ok(next) && next !== host) {
				root.MoveChildBefore(host, next);
				log("host child order restored");
			}
		} catch (e) { /* order restore is best-effort */ }
	}
	/* HOLD THE STOCK TOOLTIP LAYER AT OPACITY 0 while our page is open — the reference board's method
	   (detailed_postgame AGENTS.md: "the TooltipManager layer is held at opacity 0, then set back to '1', never
	   null"). Tooltip text still fills at opacity 0, so the capture's per-column reads keep working, but nothing
	   paints over our page: this hides both the graphs automation and the bottom-right souls summary. Restored to
	   the explicit value "1" in dropPage — a null write leaves opacity 0 hidden live.
	   OPACITY, NOT visible=false, ON PURPOSE: the capture reads the tooltip's Label texts after dispatching the
	   column's onmouseover, and that fill is only verified with the layer at opacity 0 (pak 194). An invisible
	   panel may never be laid out or filled at all, which would silently break every graph read — a mechanism
	   change that cannot be verified without a launch is not worth the risk. */
	function holdNativeTooltips(on, quiet) {
		if (!nativeRefs.found) findNativeRefs();
		var tm = nativeRefs.tooltipManager;
		if (!ok(tm)) return;
		try {
			if (on) {
				/* WRITE ONLY ON CHANGE, but still re-assert: the stock tooltip code writes its own inline opacity
				   when it shows a tip, so a tick that finds anything but "0" must write — while a tick that finds
				   "0" already there writes nothing and costs no repaint. */
				var now = null;
				try { now = tm.style.opacity; } catch (e) { /* unreadable: write anyway */ }
				if (String(now) === "0") return;
				tm.style.opacity = "0";
				if (!quiet) log("native tooltips held at opacity 0");
			} else {
				/* Restore by REMOVING our inline write rather than writing "1": the reference board's docs warn that
				   an inline opacity on the stock tooltip layer beats the stock .TooltipContainer/.TooltipVisible rules
				   and keeps panels drawn (the bottom-right stick). Clearing our inline value lets the stock rules
				   apply again; also drop TooltipVisible and dispatch the stock onmouseout on the leak panel. */
				tm.style.opacity = null;
				var p = nativeRefs.leak;
				if (ok(p)) {
					try { p.RemoveClass("TooltipVisible"); } catch (e) {}
					try { $.DispatchEvent("DispatchPanelEvent", p, "onmouseout"); } catch (e) {}
				}
				if (!quiet) log("native tooltips restored (inline opacity cleared)");
			}
		} catch (e) {}
	}
	/* HIDE THE LEAK PANEL BY OPACITY, NEVER BY visible. The panel is PostGameGraphTooltip — the very tooltip the
	   capture reads (2d_native.js TIP_ID) — and the 12/18 15:57 boot proved what visible=false costs: in the minute
	   BEFORE the page was opened the band and soulsBySource each read 40 of 40 columns; from the first hide onwards
	   every one of the 15 remaining types voided at column 0 with "the tooltip is not visible", because readTip
	   refuses a panel whose visible is false. Opacity 0 hides the painting exactly as visible=false did (the
	   bottom-right souls summary over our page) while the text keeps filling and the capture keeps reading — the
	   same mechanism, and the same proof, as the TooltipManager hold above. Restored by clearing our inline write
	   rather than forcing visible=true, so the stock show/hide rules apply again. */
	function setLeakHidden(hide, quiet) {
		if (!nativeRefs.found) findNativeRefs();
		var p = nativeRefs.leak;
		if (!ok(p)) return;
		try {
			/* WRITE ONLY ON CHANGE: the stock show path can rewrite inline opacity between ticks, so a tick that
			   finds the wanted value already there writes nothing, and one that finds it changed re-asserts. */
			var now = null;
			try { now = p.style.opacity; } catch (e) { /* unreadable: write anyway */ }
			if (hide) {
				if (String(now) === "0") return;
				p.style.opacity = "0";
			} else {
				if (now === null || now === undefined || String(now) === "") return;
				p.style.opacity = null;
				/* RELEASE ASKS THE GAME TO HIDE, NOT JUST US TO UN-HIDE (18:02 boot): while we held opacity 0 the
				   game still considered the tooltip shown — the pass was mid-hover — so clearing our write alone
				   leaves it painting (it painted bottom-right on the Career screen at 18:02:26). The stock
				   onmouseout is the game's own hide path; dispatch it only in this branch, i.e. only when we
				   actually held the panel, never on a tooltip the owner is legitimately hovering. The same
				   dispatch holdNativeTooltips(false) already uses. */
				try { p.RemoveClass("TooltipVisible"); } catch (e) {}
				try { $.DispatchEvent("DispatchPanelEvent", p, "onmouseout"); } catch (e) {}
			}
		} catch (e) { return; }
		if (!quiet) log("leak panel " + (hide ? "hidden (opacity 0)" : "restored (inline opacity cleared)") + ": " + String(p.id || ""));
	}
	/* SAME-FRAME RE-HIDE, CALLED BY THE CAPTURE (2d_native.js hover/readTip). The 18:02 boot proved the watch
	   cadence cannot close the flicker window on its own: the stock code re-shows the tooltip in the same frame
	   as each capture hover, and every watch tick that found the opacity reset had left it painting since —
	   62 re-hides in 16 seconds, several per second. So the capture re-asserts the holds immediately after each
	   hover and read, in the same frame the tooltip was shown. This entry point is quiet (no log per call) and
	   does nothing while the page is closed, so a capture running with the page closed leaves the native screen
	   exactly as the game wants it. */
	try {
		$.PS2DRehideTooltips = function () {
			if (!st.open) return;
			setLeakHidden(true, true);
			holdNativeTooltips(true, true);
		};
	} catch (e) { /* no shared scope */ }
	/* THE WATCH CADENCE. 5 s is the steady state. While a graphs pass is running — 2d_native.js publishes
	   $.PS2DGraphsPass from its setGraphState setter, on every way into and out of a pass — the native automation
	   hovers a column every few frames and each hover can re-show the stock tooltip or the leak panel over our
	   page, so the holds are re-asserted twenty times a second instead. The primary defense is the capture's own
	   same-frame re-hide ($.PS2DRehideTooltips above); this tick is the backstop for re-shows that land between
	   capture actions. The tick writes only on change (frontHost, setLeakHidden, holdNativeTooltips), so the
	   faster cadence costs timer wakeups, not repaints. */
	var WATCH_S = 5;
	var WATCH_PASS_S = 0.05;
	function graphsPassActive() {
		try { return !!$.PS2DGraphsPass; } catch (e) { return false; }
	}
	function leakWatch(on) {
		if (leakTimer) { try { $.CancelScheduled(leakTimer); } catch (e) {} leakTimer = null; }
		if (!on) return;
		leakTimer = $.Schedule(graphsPassActive() ? WATCH_PASS_S : WATCH_S, function () {
			leakTimer = null;
			if (!st.open) return;
			/* ESC IS A CLOSE THIS SCRIPT NEVER SEES — detected here now. The game closes its own post-game screen
			   on Esc and takes the layout with it, while st.open still says the page is up; until now this tick
			   kept re-showing the host on a screen the game had already closed, which is the black full-screen
			   panel that painted over the Career list and swallowed its clicks. The class, not the flag, says
			   whether anything is actually on screen — the same check open()'s lazy path uses. PSOn is added only
			   in open() and removed only in close(), each synchronous with st.open, so a tick cannot catch a
			   legitimately open page without the class, and cannot fire in the middle of open()/close()
			   themselves: those never yield to a scheduled callback. A panel the game tore down fails ok() or
			   throws on BHasClass, and both read as "gone". */
			var onScreen = false;
			try { onScreen = !!(ok(ui.view) && ui.view.BHasClass && ui.view.BHasClass("PSOn")); } catch (e) { onScreen = false; }
			if (!onScreen) {
				log("the screen went away without this script (Esc): closing the page here");
				// The same revert close() does, spelled out here because close() starts with bind() and these
				// panels may already be gone: dropPage cancels this watch, restores the leak panel, the tooltip
				// layer and the host child order, and deletes the CEF panel — every step of it guarded against
				// dead panels. cancelPass=true: the screen went away, so a running pass must stop hovering too.
				dropPage(true);
				setWaiting(false);
				if (ok(ui.view)) { try { ui.view.RemoveClass("PSOn"); } catch (e) {} }
				st.open = false;
				clearTimer();
				return;   // no re-arm: there is no page left to watch
			}
			setLeakHidden(true);
			holdNativeTooltips(true);
			frontHost();
			leakWatch(true);
		});
	}

	function open(src, force, manual, forId) {
		var which = src === 1 ? 1 : 0;
		if (!bind()) { log("the page's panels are not there; nothing to open"); return; }
		/* A PRESS ON THE GAME'S RETRY CARD (18:25 boot): Valve throttles CitadelMatchDetails, the page draws its
		   AsyncFailureContainer and #MatchID stays empty. The press must still open — the no-id path below — and
		   the log must show the press arrived, because a throttled click that never reaches this function looks
		   identical to one that does. failureCard() is the honest signal (a visible RetryButton under
		   AsyncFailureContainer), never a timeout of our own invention. */
		var id = String(forId || "") || matchId();
		// THE CARD ALONE IS NOT A THROTTLE (measured 2026-12-18 evening, console.log): every press that evening
		// found the retry card while the page had ALREADY named its match and the board was readable — the URL
		// carried the board payload — so the card sits in the tree, or answers IsVisible() true, even when the
		// match loaded fine. The honest signal that the page cannot name a match is the card AND no id; with an
		// id the normal load works and the opening wheel must play.
		var card = failureCard();
		var throttled = card && !id;
		if (manual) log("button press received" + (throttled ? " — the game's retry card is up (Valve is throttling match details)" : (card ? " — the retry card is present but the page named match " + id + "; not treating it as throttled" : "")));
		if (throttled) log("the game is throttling match details; opening anyway and saying so in the URL (&throttled=1) — the page should show the wait honestly instead of a black panel");
		// NO MATCH ID IS NO LONGER A DEAD END. Valve throttles match-details requests on this very page ("please wait a
		// little while before requesting more"), and when it does, #MatchID stays empty and the scoreboard is a retry
		// card. The map never needed the rest of the page — only a number — so the panel opens anyway and the page
		// asks for one. With an id this is exactly what it was before.
		if (!id) log("no match id on this page; opening the map so it can ask for one");
		// The watcher has usually announced this already; if it timed out before the body loaded, this is the catch.
		if (id) announce(id);
		// No id means no announcement above, and no way for the helper to know what this page is about — unless it is
		// told which tile the person pressed on the Career page. One claim per open, before the panel exists, so the
		// click is already recorded by the time the page asks what to draw.
		else claimClick();

		// ESC IS A CLOSE THIS SCRIPT NEVER SEES. The game closes its own post-game screen and takes the panel with it,
		// while this script still believes the page is open — so the next press reused a panel CEF had already torn down
		// and played the previous match, and only the page's own cancel (which calls close() and deletes the panel)
		// started a fresh one. The class, not the flag, says whether anything is actually on screen.
		var onScreen = !!(ui.view && ui.view.BHasClass && ui.view.BHasClass("PSOn"));
		if (st.open && !onScreen) {
			log("the screen went away without this script (Esc): forgetting the old page");
			dropPage(true);   // the screen went away: stop any running pass as on the watch-tick Esc path
			st.open = false;
		}

		// Same match while open: the button toggles closed. A different match: it navigates, because that is what
		// "I switched match" means.
		// NO ID IS ITS OWN ANSWER NOW. Two presses on a throttled page both have no id, and `st.id === id` used to
		// read "" === "" and toggle closed by luck; once the page had named itself, the second press reopened the
		// same match instead. Both are the same button, so both close it, and a different match still navigates.
		// `force` is the repair below and never a press: it reopens a document that drew the wrong match, and a repair
		// that closed the panel because the page still has no id would be the opposite of one.
		// THE BOARD IS PART OF WHAT "THE SAME PAGE" MEANS. Pressing the same button for the same match closes, as it
		// always did; pressing the OTHER button over an open board is a different document and navigates, which is what
		// "show me the other design" means. Comparing only the match would make the second button a close button.
		if (!force && st.open && st.src === which && (!id || st.id === id)) { close(); return; }

		/* EVERY OTHER OPEN STARTS FROM A NEW PANEL. SetURL on a panel that already holds a document is not guaranteed to
		   navigate — the same URL is certainly a no-op, and a hidden or half-torn one can be as well — and a silent no-op
		   here is the map showing the last match. Deleting first is what the working cancel path always did. */
		dropPage();
		st.open = false;
		ui.view.AddClass("PSOn");           // visible BEFORE the panel exists, so CEF is given a real box
		var panel = ensurePage();
		if (!panel) { ui.view.RemoveClass("PSOn"); log("could not create the page panel"); return; }
		diagOutsidePanels();
		$.Schedule(1.5, function () { diagOutsidePanels(); });
		nativeRefs.found = false;   // the engine may have rebuilt the tree since the last open
		setLeakHidden(true);
		holdNativeTooltips(true);
		frontHost();
		leakWatch(true);

		var you = localAccountId();
		/* THE NONCE IS A REPAIR, NOT A ROUTINE. The URL a press loads is `?v` (and the match), so the document is
		   one CEF has already got: cached and instant, revalidated as a 304 when the hour is up. What forces a
		   document CEF has never seen is `&n`, and it is added only when the page has just reported the WRONG match
		   (noteShown below) — the one situation that proves the cached document cannot be trusted. Prevention where
		   it is needed, none where it costs a round trip.
		   This is safe because a stale document is now a detected fault rather than a silent lie: the page names the
		   match it loaded in its title, and a mismatch reopens once with the nonce. */
		// No id, and a tile was pressed: the page gets the tile's own words and resolves them itself. Consumed here, so
		// one press can carry exactly one open — see the note on `pressedSpot`.
		var carry = (!manual && !id) ? sharedSpot() : "";
		// Consumed: one press carries one open. Cleared on the shared global so a later open cannot reuse it.
		try { $.DPSPressedSpot = ""; } catch (e) { /* no shared scope */ }
		var g = (which === 0 && id) ? boardPayload(id) : "";
		// ONE LINE WHEN THE URL GOES OUT WITHOUT THE BOARD, because that is the state the second real session kept landing
		// in and nothing said so: the reader had not woken for the match yet, so the URL carried nothing the game could
		// have drawn. The page asks for what it is missing (`2DPS:WANT:BOARD`) and the delivery answers it once the reader
		// wakes — press, empty URL, ask, wake, one reopen with the board.
		if (which === 0 && id && !g) log("the board is not in hand yet; this URL carries no board");
		// What this URL carried, remembered per match, because that is the answer to a page that asks for one: a page whose
		// document already had it has nothing to wait for, and a delivery must not be spent on it. Fields 8 and 9 of the
		// payload are the rows and the band (see PAYLOAD_V2.md).
		st.boardInUrl = (g && g.split("~")[7]) ? String(id) : "";
		st.bandInUrl = (g && g.split("~")[8]) ? String(id) : "";
		var url = DESIGNS[which] + "?v=" + VERSION + (throttled ? "&throttled=1" : "") +
			// `&k=1` SAYS A PAK OPENED THIS PANEL, on our board only. The page uses it to let the game answer before it
			// asks the box: the board is read a second or two after the press, so without this the first load spends a
			// start and a parse on a match whose twelve rows the game is about to hand over anyway. Sage's page reads
			// `?m` and nothing else, so his URL does not carry it.
			(which === 0 ? "&k=1" : "") + (id ? "&m=" + encodeURIComponent(id) : "") +
			(you ? "&you=" + encodeURIComponent(you) : "") +
			(carry ? "&t=" + encodeURIComponent(carry) : "") +
			// the game's own scoreboard, on our board only: Sage's page reads `?m` and nothing else, and a query it
			// does not use is a longer URL for nobody's benefit
			(g ? "&g=" + encodeURIComponent(g) : "");
		/* EVERY OPEN IS A DOCUMENT CEF HAS NEVER SEEN. See VERSION above: the sequence number is what makes the panel
		   fetch the page rather than show the copy it kept for ten minutes. `force` used to be the only path here (the
		   repair after the page reported the wrong match); it is now the ordinary one, and the repair keeps its own
		   guarantee — a second increment is a second fresh document. */
		nonce.seq = nonce.seq + 1;
		url = url + "&n=" + nonce.seq + (force ? "&r=1" : "");
		st.url = url;
		st.id = id;
		/* HOW LONG, IN ONE LINE, ON EVERY PRESS. The `&n` above is a short counter; this is the only place the real length of
		   the thing `SetURL` is handed is known. It is logged because nobody has yet measured a URL above 867 characters
		   and the title channel that carries whole documents is capped at about 4 KiB per message (docs/PITFALLS.md), so
		   the query channel may well be capped too — and if a cap ever truncates this URL, the payload says how long it
		   was supposed to be, which is what makes a truncation visible instead of a short board. Measure the ceiling from
		   these two numbers on the first press, before the band and the souls by source make the payload larger. */
		log("g " + g.length + " chars, url " + url.length + " chars");
		st.src = which;
		st.open = true;
		setWaiting(true);
		try {
			panel.SetURL(url);
		} catch (e) {
			log("SetURL refused: " + (e && e.message ? e.message : e));
			setWaiting(false);
		}
		clearTimer();
		st.timer = $.Schedule(WAIT_MS / 1000, function () {
			st.timer = null;
			setWaiting(false);
			log("page did not answer within " + (WAIT_MS / 1000) + " s: " + url);
		});
		log("open " + (id || "with no match id; the page will ask for one") +
			(which ? " on Sage's tracker" : " on our board"));
	}

	function close() {
		if (!bind()) return;
		dropPage(true);   // a real close: cancel any running graphs pass so its hovers stop re-showing tooltips
		setWaiting(false);
		ui.view.RemoveClass("PSOn");
		st.open = false;
		clearTimer();
		log("closed; the native page is back and the next press loads again");
	}

	function start() {
		if (!bind()) {
			log("no host panels found; the post-game layout may have changed");
			return;
		}
		// The instance token is a diagnostic and nothing else: the game shows this page again for the next match, and
		// whether that is a new layout instance or the old one re-bound decides how a second click behaves. A new token
		// per click means "start from scratch"; the same token twice means this script's state survives into a different
		// match, which is a bug of its own.
		log("ready, " + DESIGNS.length + " boards, ours is " + DESIGNS[0] + " (instance " + Date.now() + ")");
		watch(PING_TRIES);
	}

	// THE MERGED BUILD: THE PANELS ARE A FRAGMENT IN THIS PAK, AND THIS FILE MOUNTS THEM.
	//
	// Two shapes, one file. Standalone, this mod owns the post-game page and the page declares the five panels itself, so
	// they are already there when this script starts. Merged, QOLLOCK owns that page and includes *this script* from the
	// pak below it, and the panels arrive from `layout/post_game/2d_host.xml` through `BLoadLayout`.
	//
	// Two measured rules decide the shape of the mount, and both were paid for on 2026-12-13 and again on 2026-12-17
	// (`docs/REPLAY_MAP_ADDON.md`, `docs/FINDINGS.md` §42):
	//   1. `BLoadLayout` has to be called on a panel created for it — calling it on the page itself returns without
	//      loading anything and without throwing, which is a silent no-panels-on-screen.
	//   2. a fragment's `<scripts>` block never runs. Its `<styles>` block does, and only when the fragment includes the
	//      sheet itself. That is why the fragment carries markup and a sheet, and the code that runs it is this file,
	//      included statically by the page that owns it.
	var HOST_COMPILED = "s2r://panorama/layout/post_game/2d_host.vxml_c";
	var HOST_SOURCE = "s2r://panorama/layout/post_game/2d_host.xml";
	var hostPanel = null, mountTries = 0, MOUNT_TRIES = 25;   // 25 x 0.2 s = five seconds, then say so and stop

	function mountHost() {
		if (find("PSOpen")) {
			log("the panels came up from this pak (merged build)");
			start();
			return;
		}
		if (mountTries++ > MOUNT_TRIES) {
			log("the panel host never appeared after " + MOUNT_TRIES + " tries; the post-game page stays plain");
			return;
		}
		if (!ok(hostPanel)) {
			// A host created for this purpose, `hittest="false"` so the page underneath keeps every click, and styled
			// `.PSHost` so it is the size of the page — the panels measure their corners from it.
			hostPanel = $.CreatePanel("Panel", root, "PS2DHost", { hittest: "false", class: "PSHost" });
		}
		if (ok(hostPanel)) {
			var loaded = null;
			try { loaded = hostPanel.BLoadLayout(HOST_COMPILED, false, false); } catch (e) { log("host load threw: " + e); }
			if (!loaded) {
				// A tree that carries the source name rather than the compiled one (a developer build).
				try { loaded = hostPanel.BLoadLayout(HOST_SOURCE, false, false); } catch (e) { /* already logged once */ }
			}
			if (!loaded) {
				log("could not load " + HOST_COMPILED + " — is this pak's layout missing? (" + (mountTries - 1) + ")");
			}
		}
		$.Schedule(0.2, mountHost);
	}

	root = page();
	if (find("PSOpen")) start();
	else mountHost();

	return { open: open, close: close, matchId: matchId };
})();

// The layout's onactivate handlers resolve these by name in the layout's own script scope, so they are top level.
// Two buttons, two boards: the right one is ours, the left one is Sage's tracker.
function PSOpenPage() { if (PS2D) PS2D.open(0, false, true); }   // a press, not a tile
function PSSagePage() { if (PS2D) PS2D.open(1, false, true); }   // a press, not a tile
function PSClosePage() { if (PS2D) PS2D.close(); }
