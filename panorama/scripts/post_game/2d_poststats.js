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
	var VERSION = "181";
	var WAIT_MS = 9000;    // a CEF request unfinished by now is not coming; say so instead of showing a blank screen
	var CLOSE_TITLE = "2DPS:CLOSE";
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

	var root = null;
	var ui = { open: null, view: null, wait: null, page: null, ping: null };
	// `fixed` is one entry per (asked, reported) match pair: the page may be reopened once to correct a wrong
	// document, never in a loop. See noteShown().
	// `auto` is the same one-shot idea for the page's own failure card: a throttled page is opened on once, and that
	// is the end of it for this page lifetime. See failureCard().
	var st = { url: "", id: "", src: 0, open: false, timer: null, fixed: {}, auto: false };
	var ping = { seq: 0, match: "" };

	function ok(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
	function log(msg) { $.Msg("[2DPS] " + msg); }
	function find(id) {
		if (!ok(root)) return null;
		var hit = root.FindChildTraverse(id);
		return ok(hit) ? hit : null;
	}

	function bind() {
		root = $.GetContextPanel();
		ui.open = find("PSOpen");
		ui.view = find("PSView");
		ui.wait = find("PSWait");
		// Not part of the missing-panel check: without it there is simply no prefetch, which is not a broken mod.
		ui.ping = find("PSPing");
		if (!ok(ui.open) || !ok(ui.view) || !ok(ui.wait)) {
			log("missing panels (open=" + ok(ui.open) + " view=" + ok(ui.view) + " wait=" + ok(ui.wait) + ")");
			return false;
		}
		return true;
	}

	// One GET, issued by Panorama's own image loader rather than by CEF: no CORS, no private-network preflight, and it
	// works whether or not a panel has been opened. The sequence number is not decoration — Panorama caches image urls
	// by string, so the same url twice is a cache hit and no request at all.
	// `&you=` rides along: the helper learns whose match history to keep warm from it, and a fresh install has no other
	// way to be told. An older helper ignores a parameter it does not read.
	function announce(id) {
		if (!id || id === ping.match || !ok(ui.ping)) return;
		ping.match = id;
		ping.seq = ping.seq + 1;
		var you = localAccountId();
		var url = LOCAL + "/seen?m=" + id + "&n=" + ping.seq + (you ? "&you=" + encodeURIComponent(you) : "");
		try {
			ui.ping.SetImage(url);
			log("asked the companion for match " + id);
		} catch (e) {
			log("companion request refused: " + (e && e.message ? e.message : e));
		}
	}

	// THE BOARD IN THE QUERY, when the game's own scoreboard has been read for this match.
	//
	// `2d_native.js` walks the post-game panels and leaves the result in `$.PS2DBoard` — the one thing Panorama lets two
	// scripts in one layout share (FINDINGS §20). This packs it for the URL, because the URL is the only channel the
	// page has: ~1 KB a match against the 2.8 KB of the pak's own JSON, since a row is eleven numbers and a name and no
	// key is repeated 12 times. The page decodes it into the document shape it already draws, so the board, the table,
	// the player tab and the versus tab read the game's own numbers immediately and the box's parse replaces them when
	// it lands.
	//
	// WHY NOT A SEPARATE MESSAGE. A CEF panel gives the host exactly one channel back (the title) and no channel in.
	// `SetURL` is the in-channel, so the payload that has to reach the page travels in it; a nonce, a match and a
	// capture are all just query, and the page reads `?v`, `?m`, `?you`, `?t` and now `?g` by the same rule.
	//
	// The name is the only free text, so it is percent-encoded and `~` is escaped by hand: `encodeURIComponent` leaves
	// `~` alone, and `~` is the field separator here.
	function boardParam(id) {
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
			var name = p.personaname
				? encodeURIComponent(String(p.personaname)).replace(/~/g, "%7E")
				: "";
			rows.push([
				slot, num(p.account_id), num(p.hero_id), num(p.net_worth), num(p.kills),
				num(p.deaths), num(p.assists), num(p.player_damage), num(p.objective_damage),
				num(p.player_healing), num(p.mvp_rank), name
			].join(","));
		}
		var score = mi.team_score || [];
		var payload = [
			"1", num(mi.match_id || id), num(mi.duration_s),
			(mi.winning_team === null || mi.winning_team === undefined) ? "-1" : num(mi.winning_team),
			score.length === 2 ? num(score[0]) : "",
			score.length === 2 ? num(score[1]) : "",
			num(board.at), rows.join(";")
		].join("~");
		return "&g=" + encodeURIComponent(payload);
	}

	function num(value) {
		var n = Number(value);
		return isFinite(n) ? Math.round(n) : 0;
	}

	// WHICH TILE WAS PRESSED, when this page cannot name the match.	//
	// Valve's throttle leaves #MatchID empty, so every route to an id inside this page is empty too. The tiles on the
	// Career page carry no id and no handler — their click is native C++ — but they do carry their own text, and that
	// text names the match (duration and souls, resolved by the companion against the account's own history). The one
	// thing the game cannot tell anybody is which tile the pointer was on; the dashboard probe reports that, and this
	// is the press that makes it a click: it fires exactly when a page opens with no id, which is exactly the case that
	// used to show Valve's retry card with the wrong match behind it.
	function claimClick() {
		if (!ok(ui.ping)) return;
		ping.seq = ping.seq + 1;
		var you = localAccountId();
		try {
			ui.ping.SetImage(LOCAL + "/claim?n=" + ping.seq + (you ? "&you=" + encodeURIComponent(you) : ""));
			log("no match id: asking the companion which tile was pressed");
		} catch (e) {
			log("claim refused: " + (e && e.message ? e.message : e));
		}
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
		if (!st.auto && failureCard()) {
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
	// was working, which is the one outcome worth avoiding here.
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
		ui.page = $.CreatePanel("CitadelHTMLPanel", ui.view, "PSPage");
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

	function dropPage() {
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
	function open(src, force, manual) {
		var which = src === 1 ? 1 : 0;
		if (!bind()) { log("the page's panels are not there; nothing to open"); return; }
		var id = matchId();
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
			dropPage();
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
		var url = DESIGNS[which] + "?v=" + VERSION + (id ? "&m=" + encodeURIComponent(id) : "") +
			(you ? "&you=" + encodeURIComponent(you) : "") +
			(carry ? "&t=" + encodeURIComponent(carry) : "") +
			// the game's own scoreboard, on our board only: Sage's page reads `?m` and nothing else, and a query it
			// does not use is a longer URL for nobody's benefit
			(which === 0 && id ? boardParam(id) : "");
		/* EVERY OPEN IS A DOCUMENT CEF HAS NEVER SEEN. See VERSION above: the sequence number is what makes the panel
		   fetch the page rather than show the copy it kept for ten minutes. `force` used to be the only path here (the
		   repair after the page reported the wrong match); it is now the ordinary one, and the repair keeps its own
		   guarantee — a second increment is a second fresh document. */
		nonce.seq = nonce.seq + 1;
		url = url + "&n=" + nonce.seq + (force ? "&r=1" : "");
		st.url = url;
		st.id = id;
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
		dropPage();
		setWaiting(false);
		ui.view.RemoveClass("PSOn");
		st.open = false;
		clearTimer();
		log("closed; the native page is back and the next press loads again");
	}

	if (!bind()) {
		log("no host panels found; the post-game layout may have changed");
		return { open: function () {}, close: function () {}, matchId: function () { return ""; } };
	}
	// The instance token is a diagnostic and nothing else: the game shows this page again for the next match, and
	// whether that is a new layout instance or the old one re-bound decides how a second click behaves. A new token per
	// click means "start from scratch"; the same token twice means this script's state survives into a different match,
	// which is a bug of its own.
	log("ready, " + DESIGNS.length + " boards, ours is " + DESIGNS[0] + " (instance " + Date.now() + ")");
	watch(PING_TRIES);

	return { open: open, close: close, matchId: matchId };
})();

// The layout's onactivate handlers resolve these by name in the layout's own script scope, so they are top level.
// Two buttons, two boards: the right one is ours, the left one is Sage's tracker.
function PSOpenPage() { if (PS2D) PS2D.open(0, false, true); }   // a press, not a tile
function PSSagePage() { if (PS2D) PS2D.open(1, false, true); }   // a press, not a tile
function PSClosePage() { if (PS2D) PS2D.close(); }
