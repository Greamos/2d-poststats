// 2D-POSTSTATS — the host, and the only code this mod ships.
//
// It draws nothing. The view is the hosted page; this file's job is to know which match is on the post-game page, put
// that match in the URL, and create or destroy one CEF panel. Everything the map is — art, projection, trails, hero
// icons, panes, timeline, copy, its own Close button — is the page, so a change there is a deploy, never a pak.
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
	// No query here: the URL is built once, below, from PAGE + VERSION + the match + who you are. A query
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
	var PAGE = "https://greamos.github.io/deadlock-postgame-map/replay.html";
	var VERSION = "156";     // part of the URL on purpose: a changed contract is a different URL, never a stale cache
	var WAIT_MS = 9000;    // a CEF request unfinished by now is not coming; say so instead of showing a blank screen
	var CLOSE_TITLE = "2DPS:CLOSE";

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
	var st = { url: "", id: "", open: false, timer: null, fixed: {} };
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
	function announce(id) {
		if (!id || id === ping.match || !ok(ui.ping)) return;
		ping.match = id;
		ping.seq = ping.seq + 1;
		var url = LOCAL + "/seen?m=" + id + "&n=" + ping.seq;
		try {
			ui.ping.SetImage(url);
			log("asked the companion for match " + id);
		} catch (e) {
			log("companion request refused: " + (e && e.message ? e.message : e));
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
			if (st.open && st.id !== id) open();
			return;
		}
		if (tries <= 0) {
			// Still no id with the panel open: keep looking on a slow timer rather than giving up, because the id often
			// arrives a few seconds after the page draws. One probe every two seconds walks the tree, not the frame.
			if (st.open && !st.id) $.Schedule(2.0, function () { watch(1); });
			return;
		}
		$.Schedule(PING_FIRST, function () { watch(tries - 1); });
	}

	// The match the page is showing. #MatchID is a Label the post-game page fills in (four copies, one per carousel
	// screen); the first one holding digits is the id. It is filled asynchronously, so this is asked at press time.
	function matchId() {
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
		open(true);   // the repair: a URL CEF has never seen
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

	function open(force) {
		if (!bind()) { log("the page's panels are not there; nothing to open"); return; }
		var id = matchId();
		// NO MATCH ID IS NO LONGER A DEAD END. Valve throttles match-details requests on this very page ("please wait a
		// little while before requesting more"), and when it does, #MatchID stays empty and the scoreboard is a retry
		// card. The map never needed the rest of the page — only a number — so the panel opens anyway and the page
		// asks for one. With an id this is exactly what it was before.
		if (!id) log("no match id on this page; opening the map so it can ask for one");
		// The watcher has usually announced this already; if it timed out before the body loaded, this is the catch.
		if (id) announce(id);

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
		if (st.open && st.id === id) { close(); return; }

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
		var url = PAGE + "?v=" + VERSION + (id ? "&m=" + encodeURIComponent(id) : "") +
			(you ? "&you=" + encodeURIComponent(you) : "");
		if (force) {
			nonce.seq = nonce.seq + 1;
			url = url + "&n=" + nonce.seq;
		}
		st.url = url;
		st.id = id;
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
		log("open " + (id || "with no match id; the page will ask for one"));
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
	log("ready, page is " + PAGE);
	watch(PING_TRIES);

	return { open: open, close: close, matchId: matchId };
})();

// The layout's onactivate handlers resolve these by name in the layout's own script scope, so they are top level.
function PSOpenPage() { if (PS2D) PS2D.open(); }
function PSClosePage() { if (PS2D) PS2D.close(); }
