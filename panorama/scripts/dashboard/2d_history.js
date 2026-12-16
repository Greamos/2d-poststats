// Which match does a match-history row name — and which row did the owner actually click?
//
// The rows are built by script on two pages and their shape is not knowable from the markup: the profile page fills
// #MatchBlockBigContainer (the three big tiles) and #MatchBlockMiniContainer (the small win/loss tiles), and the All
// Matches page fills an empty <Panel id="MatchListing" />. Nothing in those files carries a literal
// CitadelProfileMatchHistoryNavigate(...) — the handler is on generated children — so the only way to know which id a
// row names is to read the row at runtime.
//
// WHERE IT LOOKS: only inside those four verified owners, in declaration order — the two profile strips, the
// #MatchHistoryList that holds them, and the #MatchListing the All Matches page mounts. No page-wide walk, no document
// search: a row is a child of one of those containers, and each row is read under its own depth and step budget. What
// stays generic is the *handler*: whatever navigate call a generated row carries, the function name and the literal id
// are parsed out of its onactivate/ondoubleclick string, so a renamed or different navigate function still works.
//
// WHAT IT LOGS, and in the format it has always used: per row, each child panel's id, class, visible text (capped) and
// handler, plus any 6-to-20 digit run in those — that is how the row shape keeps being learned. Plus one line per
// container, once, so a single session answers whether those tiles carry an id at all:
//   [2DPS-HIST] big container: 3 row(s), 3 with a navigate id
//
// TELLING THE COMPANION: two kinds of note reach the local companion over a 1px hidden Image — the mechanism the HUD
// hook already uses — both to http://127.0.0.1:47615:
//   /note?m=<id>&from=list&n=<counter>   once per id the scan reads off a row;
//   /note?m=<id>&from=click&n=<counter>  when the owner clicks a row this script hooked.
// The counter is not decoration: Panorama caches image urls by string, so the same url twice is a cache hit and no
// request at all.
//
// WHY THE CLICK NOTE IS THE ONE THAT MATTERS: when Valve throttles the native match-history page it leaves #MatchID
// empty, so the pak has nothing to navigate with and the page reopens showing whatever it showed last — the owner
// clicks a different match and the panel shows the old one. "The person clicked THIS row" is the only evidence that
// survives that.
//
// WHY THE HOOK IS SAFE: SetPanelEvent("onactivate", fn) REPLACES the native handler, one slot per event, so a hook that
// only recorded the id would turn a working row into a dead one. The hook is therefore installed only on the panel that
// carries the navigate call, only on the event that panel already uses (onactivate or ondoubleclick), and only when the
// function the handler names is callable from this scope. It calls that function FIRST with the row's id and notes the
// click only afterwards: a failure in our note cannot stop the row, and a throwing native function leaves the row
// exactly as broken as it already was. Reachability is unproven — the native handler compiled in the layout's own
// scope, and Panorama gives a layout one global scope, but this script is included from the page rather than declared
// in it — so it is decided at runtime by a typeof check inside try/catch. Not callable means the row is left untouched,
// attribute and events included, and the miss is logged once. A missed click is bad; a dead row is worse.
//
// Nothing here draws, reads input, or creates a visible panel.
(function () {
	"use strict";

	var LOCAL = "http://127.0.0.1:47615";
	var SCAN_EVERY = 3.0;    // rows arrive asynchronously; this is a slow look, not a loop
	var ROWS = 6;            // rows read per container per pass: the strips hold three each, the listing more
	var ROW_DEPTH = 8;       // a row's handler sits in the row, not below the tile
	var ROW_NODES = 60;      // steps per row, so one deep row cannot spend the pass
	var EMPTY_WAIT = 3;      // passes an empty container is allowed before "0 row(s)" is the answer, not a retry
	var ID_SHAPE = /\b[0-9]{6,20}\b/g;
	var NAV_CALL = /([A-Za-z_$][A-Za-z0-9_$]*)\s*\(\s*([0-9]{1,20})\s*\)/;   // fn + a literal id, never a computed one
	var NAV_NAME = /navigat/i;   // CitadelProfileMatchHistoryNavigate, CitadelMatchHistoryNavigate, ...

	// The verified owners, in the order the profile page declares them, and the words each one is reported with.
	// Nothing outside these four is scanned.
	var OWNERS = [
		{ id: "MatchBlockBigContainer", name: "big container" },
		{ id: "MatchBlockMiniContainer", name: "mini container" },
		{ id: "MatchHistoryList", name: "history list" },
		{ id: "MatchListing", name: "listing" }
	];

	var ping = null;         // the hidden Image every note goes through
	var seq = 0;             // per-request counter, see note()
	var noted = {};          // ids already handed over by the list scan, so one row is one request
	var dead = {};           // handler functions already reported as not callable from here
	var hooked = {};         // "<fn>:<id>" already announced, so a steady page stays quiet
	var seen = {};           // container id -> the row count its change line last reported
	var told = {};           // container id -> its one "N row(s), M with a navigate id" line has been said
	var empty = {};          // container id -> passes it has been found empty, so "0 row(s)" is not said too early
	var saidNone = false;    // one "nothing found here" per page instance, not one every three seconds

	function say(text) {
		try { $.Msg("[2DPS-HIST] " + text); } catch (e) { /* no console */ }
	}

	// The row's handler string, and which event carries it: onactivate is what a tile uses, ondoubleclick is what some
	// layouts use instead, and the hook has to replace the event the row actually has.
	function handlerOf(p) {
		var out = { event: "onactivate", act: "" };
		try {
			if (p.GetAttribute) {
				out.act = String(p.GetAttribute("onactivate", "") || "");
				if (!out.act) {
					out.act = String(p.GetAttribute("ondoubleclick", "") || "");
					if (out.act) out.event = "ondoubleclick";
				}
			}
		} catch (e) { /* no attributes */ }
		if (!out.act) {
			try { out.act = String(p.onactivate || ""); } catch (e) { /* no property */ }
		}
		return out;
	}

	function numbersIn(text) {
		var out = [], m;
		ID_SHAPE.lastIndex = 0;
		while ((m = ID_SHAPE.exec(text)) !== null) out.push(m[0]);
		return out;
	}

	// The navigate call a handler string names, as { fn, id }, or null. A handler such as
	// "CitadelProfileShowMatchHistoryTab( 0 )" is not one: the name has to say navigate, and the id has to be a literal,
	// because an id computed inside the handler can neither be reused for a note nor be called back with.
	function navCallIn(act) {
		var m = null;
		try { m = NAV_CALL.exec(String(act || "")); } catch (e) { return null; }
		if (!m) return null;
		if (!NAV_NAME.test(m[1])) return null;
		if (!m[2] || m[2] === "0") return null;
		return { fn: m[1], id: m[2] };
	}

	// Where a global declared by a layout script can be found, if it can be found at all. Panorama gives a layout one
	// global scope and this script is included from the page, so the page's own functions should be here — but the
	// object holding that scope is not documented, so every candidate is one typeof away from "no".
	function globalScope() {
		var g = null;
		try { if (typeof window !== "undefined" && window) g = window; } catch (e) { g = null; }
		if (!g) { try { if (typeof globalThis !== "undefined" && globalThis) g = globalThis; } catch (e) { g = null; } }
		if (!g) { try { g = Function("return this")(); } catch (e) { g = null; } }
		return g;
	}

	// The function a row's handler names, or null when this scope cannot reach it. Never assumed, always typeof-checked.
	function callable(name) {
		try {
			if (!name) return null;
			var g = globalScope();
			if (!g) return null;
			if (typeof g[name] === "function") return g[name];
		} catch (e) { /* not reachable */ }
		return null;
	}

	// Record an id with the local companion. Nothing about the page changes: the Image is one pixel, transparent and
	// hittest=false, and it is created under our own context panel, never inside a row.
	function note(id, why, from) {
		try {
			if (!id) return;
			if (!ping) {
				ping = $.CreatePanel("Image", $.GetContextPanel(), "PSHistPing");
				if (ping) {
					ping.hittest = false;
					ping.style.width = "1px";
					ping.style.height = "1px";
					ping.style.opacity = "0";
				}
			}
			if (!ping) return;
			seq = (seq + 1) % 100000;
			// The sequence number is what makes this a request: Panorama caches image urls by string, so the same url
			// twice is a cache hit and no request at all — and the same id is noted more than once.
			ping.SetImage(LOCAL + "/note?m=" + id + "&from=" + (from || "list") + "&n=" + seq);
			say("noted " + id + " (" + why + ")");
		} catch (e) {
			say("could not reach the companion: " + e);
		}
	}

	// A hover recorder on the row. This does NOT touch onactivate: the click hook is the only thing that may replace it,
	// and only when the native handler is callable. The id is a parameter, so each row's closure is its own even though
	// the loop variable is a var.
	function watch(row, id) {
		try {
			if (!row || !id || !row.SetPanelEvent) return;
			row.SetPanelEvent("onmouseover", function () { note(id, "hover", "hover"); });
		} catch (e) {
			say("could not watch " + id + ": " + e);
		}
	}

	// The click hook, on the panel that carries the navigate call. Installed again on every pass rather than tracked per
	// panel, so a row the game rebuilds underneath us — which is exactly what a throttled page does — is hooked again
	// without bookkeeping. The line is said once per handler/id pair.
	function hookRow(hit) {
		var native = callable(hit.fn);
		if (!native) {
			// Hands off entirely: the native handler is the only thing that knows how to open the match, so a function we
			// cannot call means the row keeps exactly the attribute and events it already has.
			if (!dead[hit.fn]) {
				dead[hit.fn] = 1;
				say("cannot call " + hit.fn + " from here; leaving its rows untouched");
			}
			return;
		}
		var key = hit.fn + ":" + hit.id;
		try {
			hit.panel.SetPanelEvent(hit.event, function () {
				// Native first: it is the only thing that opens the match, and our note must not be able to stop it.
				try { native(hit.id); } catch (e) { say("native " + hit.fn + "(" + hit.id + ") threw: " + e); }
				note(hit.id, "click", "click");
			});
			// Last, and only here: a row whose handler is unreachable keeps every event it came with, including this one.
			watch(hit.panel, hit.id);
			if (!hooked[key]) {
				hooked[key] = 1;
				say("click hook on " + key);
			}
		} catch (e) {
			say("could not hook " + key + ": " + e);
		}
	}

	// The first navigate call in a row's own or a child's handler, as { panel, fn, id, event }, or null. Nothing is logged
	// here: this runs every pass, and it stays inside one row under ROW_DEPTH and ROW_NODES.
	function firstCallIn(p, depth, budget) {
		if (!p || depth > ROW_DEPTH || budget.left <= 0) return null;
		budget.left = budget.left - 1;
		var h = handlerOf(p);
		var call = navCallIn(h.act);
		if (call) return { panel: p, fn: call.fn, id: call.id, event: h.event };
		var kids = 0;
		try { kids = p.GetChildCount ? p.GetChildCount() : 0; } catch (e) { kids = 0; }
		for (var i = 0; i < kids && budget.left > 0; i++) {
			var child = null;
			try { child = p.GetChild(i); } catch (e) { child = null; }
			var hit = firstCallIn(child, depth + 1, budget);
			if (hit) return hit;
		}
		return null;
	}

	// One row, depth first, capped: an id lives either in a handler or in a label's text. `found` collects the first
	// navigate id the row names, wherever in the row it sits. This is the shape log, so it runs only when a container's
	// row count changes rather than on every pass.
	function walk(p, depth, row, found) {
		if (!p || depth > 7) return;
		var id = "", cls = "", text = "", act = "";
		try { id = String(p.id || ""); } catch (e) { /* none */ }
		try { cls = String(p.GetAttribute ? (p.GetAttribute("class", "") || "") : ""); } catch (e) { /* none */ }
		try { text = p.text ? String(p.text).slice(0, 40) : ""; } catch (e) { /* none */ }
		act = handlerOf(p).act;
		if (found && !found.id) {
			var call = navCallIn(act);
			if (call) found.id = call.id;
		}
		if (id || text || act) {
			var nums = numbersIn(id + " " + text + " " + cls + " " + act);
			say("row" + row + " d" + depth +
				(id ? " #" + id : "") +
				(cls ? " ." + cls.split(" ")[0] : "") +
				(text ? " \"" + text + "\"" : "") +
				(act ? " @" + act.slice(0, 60) : "") +
				(nums.length ? "  numbers=" + nums.join(",") : ""));
		}
		var kids = 0;
		try { kids = p.GetChildCount ? p.GetChildCount() : 0; } catch (e) { kids = 0; }
		for (var i = 0; i < kids; i++) {
			var child = null;
			try { child = p.GetChild(i); } catch (e) { child = null; }
			walk(child, depth + 1, row, found);
		}
	}

	// Is this child one of the containers we scan in its own right? #MatchHistoryList's children are the two strips, so
	// counting them as rows would read — and hook — the same tiles twice.
	function isOwner(p) {
		var id = "";
		try { id = String(p.id || ""); } catch (e) { return false; }
		for (var i = 0; i < OWNERS.length; i++) {
			if (OWNERS[i].id === id) return true;
		}
		return false;
	}

	// The one line per container that answers whether its rows carry an id. A container that is present but still empty
	// is a retryable state, not an answer, so it is asked again next pass; after EMPTY_WAIT passes empty is the answer.
	function report(o, rows, withId) {
		if (told[o.id]) return;
		if (!rows) {
			empty[o.id] = (empty[o.id] || 0) + 1;
			if (empty[o.id] < EMPTY_WAIT) return;
		}
		told[o.id] = 1;
		say(o.name + ": " + rows + " row(s), " + withId + " with a navigate id" +
			(rows > ROWS ? " (first " + ROWS + " read)" : ""));
	}

	// One container per call, never the page. Everything below it is a child of it by construction of the markup.
	function lookOwner(o) {
		var box = null;
		try {
			var here = $.GetContextPanel();
			if (here && here.FindChildTraverse) box = here.FindChildTraverse(o.id);
		} catch (e) { box = null; }
		if (!box) return false;
		var rows = 0;
		try { rows = box.GetChildCount ? box.GetChildCount() : 0; } catch (e) { rows = 0; }
		var upto = Math.min(rows, ROWS);
		var withId = 0;
		var changed = rows !== seen[o.id];
		if (changed) {
			seen[o.id] = rows;
			// The listing keeps the wording it has always had; the other three name themselves, or three identical lines
			// in one pass would say nothing about which strip they came from.
			if (rows) say((o.id === "MatchListing" ? "listing has " : o.name + ": ") + rows + " row(s)");
		}
		for (var i = 0; i < upto; i++) {
			var row = null;
			try { row = box.GetChild(i); } catch (e) { row = null; }
			if (!row || isOwner(row)) continue;
			var hit = firstCallIn(row, 0, { left: ROW_NODES });
			if (hit) {
				withId++;
				if (!noted[hit.id]) {
					noted[hit.id] = 1;
					note(hit.id, "row " + i, "list");
				}
				hookRow(hit);
			}
			if (changed) {
				var found = { id: "" };
				walk(row, 0, i, found);
			}
		}
		report(o, rows, withId);
		return true;
	}

	function look() {
		var any = false;
		try {
			for (var i = 0; i < OWNERS.length; i++) {
				if (lookOwner(OWNERS[i])) any = true;
			}
		} catch (e) {
			say("probe failed: " + e);
		}
		if (any) {
			saidNone = false;
		} else if (!saidNone) {
			saidNone = true;
			say("no MatchListing on this page");
		}
		$.Schedule(SCAN_EVERY, look);
	}

	$.Schedule(2.5, look);
})();

// ---------------------------------------------------------------------------------------------------------------
// WHICH TILE IS UNDER THE POINTER — the missing half of the click problem (docs/HANDOFF_CLICK.md §3).
//
// The tiles carry no handler and no id: their click is native C++, so there is no event to wrap and no argument to
// read. What they DO carry is their own text — hero, duration, date, result and the souls figure — and that text
// names the match exactly: `(duration, souls)` picked one match out of the 272 in this player's provider history,
// with the souls figure being floor(net_worth/1000) as printed ("59k" for 59977). So the pak owes the companion one
// fact it cannot get any other way: WHICH TILE the pointer was on when the person clicked.
//
// READ-ONLY, AND THREE WAYS AT ONCE. Nothing here installs an event on a game row — the click hook that used to try
// is gone, because replacing onactivate on a row that has no onactivate did nothing. Instead, per pass, every row is
// asked three questions and the answer is only used when exactly one row answers yes:
//
//   hover-style  row.BHasHoverStyle()          — the engine's own "the pointer is on this panel"
//   overlay      child #Overlay is visible      — the tile's own hover affordance ("VIEW DETAILS")
//   cursor       the pointer is inside the row  — GameUI.GetCursorPosition() against the row's rect
//
// One unique yes is evidence; two rows saying yes is not, and is reported as nothing rather than guessed at. A wrong
// claim would open a match nobody pointed at, which is worse than the picker this replaces.
//
// WHAT IT SAYS. One line per row change (`[2DPS-PTR]`), plus one ping to the companion's /cursor so a click that
// happens 200 ms later has something to resolve — the click itself is invisible to Panorama, but the pointer is not.
(function () {
	"use strict";

	var LOCAL = "http://127.0.0.1:47615";
	var EVERY = 0.2;          // s: a press is 200 ms of pointer, so the look has to be faster than a press
	var IDLE_EVERY = 2.0;     // s: while no match-history container is on screen there is nothing to look at
	var REINDEX_EVERY = 3.0;  // s: the game rebuilds rows on every page and every filter change
	var MAX_ROWS = 24;        // a container holds 3, 6 or 16; the cap is there so a bug cannot walk a page
	var TEXT_DEPTH = 3;       // a tile's labels sit one to three levels under the row
	var TEXT_NODES = 40;

	var OWNERS = ["MatchBlockBigContainer", "MatchBlockMiniContainer", "MatchHistoryList", "MatchListing"];
	var DUR = /^\d{1,2}:\d{2}$/;
	var WHEN = /^\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}(\s*[AP]M)?$/i;
	var SOULS = /^\d{1,4}(?:[.,]\d)?k$/i;
	var RESULT = /^(win|loss|not scored|abandoned|draw)$/i;
	// Words that are on every tile and identify nothing: they are skipped when looking for the hero's name.
	var NOISE = { "ranked": 1, "standard match": 1, "brawl": 1, "view details": 1, "avg round": 1, "-": 1, "": 1 };

	var rows = [];            // { owner, index, panel }, rebuilt every REINDEX_EVERY
	var indexedAt = 0;
	var lastKey = "";         // owner#index of the row the pointer was last seen on
	var ping = null;
	var seq = 0;
	var saidCaps = false;
	var saidKind = "";
	var saidPress = false;
	// BRISK ONLY WHILE THE POINTER IS INSIDE A HISTORY PANEL. The 5 Hz look exists to catch the tile under the pointer
	// a moment before a press; the press itself is an event on the row, so nothing needs looking at while the pointer is
	// somewhere else — and the Career page can stay loaded while a match is being played, which is why this is gated on
	// the pointer being inside a container rather than on the page merely existing.
	var brisk = false;

	function say(text) { try { $.Msg("[2DPS-PTR] " + text); } catch (e) { /* no console */ } }
	function ok(p) { return !!(p && p.IsValid && p.IsValid()); }

	function ctx() { try { return $.GetContextPanel(); } catch (e) { return null; } }

	// refill the row list, one container at a time: a page shows one of them, and the others cost one lookup each
	function reindex(force) {
		var now = Date.now() / 1000;
		if (!force && rows.length && now - indexedAt < REINDEX_EVERY) return;
		indexedAt = now;
		var here = ctx(), out = [];
		if (!here || !here.FindChildTraverse) { rows = out; return; }
		for (var o = 0; o < OWNERS.length; o++) {
			var box = null;
			try { box = here.FindChildTraverse(OWNERS[o]); } catch (e) { box = null; }
			if (!ok(box)) continue;
			armContainer(box);
			var n = 0;
			try { n = box.GetChildCount ? box.GetChildCount() : 0; } catch (e) { n = 0; }
			for (var i = 0; i < n && i < MAX_ROWS; i++) {
				var row = null;
				try { row = box.GetChild(i); } catch (e) { row = null; }
				if (!ok(row)) continue;
				// #MatchHistoryList's children are the two strips, and an owner inside an owner is not a row
				var rid = "";
				try { rid = String(row.id || ""); } catch (e) { rid = ""; }
				if (OWNERS.indexOf(rid) >= 0) continue;
				var entry = { owner: OWNERS[o], index: i, panel: row };
				out.push(entry);
				arm(entry);
			}
		}
		rows = out;
	}

	// Pointer in, brisk on; pointer out, brisk off. Armed once per container panel, marked with an attribute, and every
	// call guarded: an event name this build does not know leaves the page exactly as it was, and the press listener —
	// which is what the click path actually depends on — is untouched either way.
	function armContainer(box) {
		try {
			if (box.GetAttribute && String(box.GetAttribute("2dps-enter", "") || "") === "1") return;
			box.SetPanelEvent("onmouseover", function () { brisk = true; });
			box.SetPanelEvent("onmouseout", function () { brisk = false; });
			if (box.SetAttribute) box.SetAttribute("2dps-enter", "1");
		} catch (e) { /* the slow look is the whole answer on a build without these events */ }
	}

	// A PRESS IS AN EVENT, NOT AN INFERENCE. `onactivate` on these rows is handled in native C++ — that is why the
	// click hook in this file's first half found nothing to wrap — but `onmousedown` is a different event on the same
	// panel, and adding it replaces nothing: the tile still opens the game's own page exactly as it did. What it adds
	// is the one fact the game never publishes: WHICH TILE the person pressed, known at the instant of the press
	// instead of inferred afterwards from where the pointer happened to be.
	//
	// Armed once per row panel, marked with an attribute rather than a bookkeeping map, so a row the game rebuilds is
	// armed again and a row that is already armed is not touched a second time. Every call is inside try/catch: an
	// event name this build does not know must leave the tile exactly as it was.
	function arm(where) {
		var row = where.panel;
		try {
			if (row.GetAttribute && String(row.GetAttribute("2dps-press", "") || "") === "1") return;
			row.SetPanelEvent("onmousedown", function () {
				var spot = print(row);
				spot.how = "press";
				say("press " + where.owner + "#" + where.index + " " + (spot.hero || "?") + " " +
					(spot.dur || "no duration") + " " + (spot.souls || "no souls"));
				if (spot.dur && spot.souls) press(spot, where);
				else if (!saidPress) {
					saidPress = true;
					say("a tile with no duration or souls was pressed: nothing to resolve");
				}
			});
			if (row.SetAttribute) row.SetAttribute("2dps-press", "1");
		} catch (e) {
			say("could not listen for a press on " + where.owner + "#" + where.index + ": " + e);
		}
	}

	// The press itself: one request that both remembers the tile and claims the match it names. The companion answers
	// with the id in a header (a 1px Image cannot read a body), and the post-game page that the game is about to open
	// will find that claim waiting for it — which is the whole point, because a throttled page never names a match.
	function press(spot, where) {
		// THE TILE'S OWN TEXT, LEFT WHERE THE NEXT PAGE CAN READ IT. A throttled row carries no navigate id
		// (`listing: 16 row(s), 0 with a navigate id`), but (duration, souls) picks one match out of a player's history,
		// and this is the only place that knows which tile was pressed.
		//
		// A GLOBAL, NOT AN EVENT. `$.DispatchEvent` refuses any name the engine has not registered — measured
		// 2026-12-16: "Invalid event name to DispatchEvent ('2DPSRowPressed')" — and `$.RegisterForUnhandledEvent`
		// refuses the same way, so a custom broadcast does not exist here. `$.persistentStorage` does not exist either.
		// What does exist is the one global scope Panorama shares across its layouts, so the post-game script reads
		// this value when it builds the URL.
		try {
			$.DPSPressedSpot = String((spot.hero || "") + "|" + (spot.dur || "") + "|" + (spot.souls || "") +
				"|" + (spot.when || "") + "|" + (spot.result || ""));
		} catch (e) {
			say("could not share the pressed tile: " + e);
		}
		try {
			if (!ping) {
				ping = $.CreatePanel("Image", ctx(), "PSPointerPing");
				if (ping) {
					ping.hittest = false;
					ping.style.width = "1px";
					ping.style.height = "1px";
					ping.style.opacity = "0";
				}
			}
			if (!ping) return;
			seq = (seq + 1) % 100000;
			ping.SetImage(LOCAL + "/press?dur=" + encodeURIComponent(spot.dur) +
				"&souls=" + encodeURIComponent(soulsNumber(spot.souls)) +
				"&when=" + encodeURIComponent(spot.when) +
				"&res=" + encodeURIComponent(spot.result) +
				"&row=" + where.index + "&how=press&n=" + seq);
		} catch (e) {
			say("could not reach the companion on a press: " + e);
		}
	}

	// the pointer, in the coordinate space a panel's rect is in
	function cursor() {
		try {
			if (typeof GameUI === "undefined" || !GameUI || !GameUI.GetCursorPosition) return null;
			var p = GameUI.GetCursorPosition();
			if (!p) return null;
			var x = Number(p[0] !== undefined ? p[0] : p.x);
			var y = Number(p[1] !== undefined ? p[1] : p.y);
			return isFinite(x) && isFinite(y) ? { x: x, y: y } : null;
		} catch (e) { return null; }
	}

	// a row's rectangle in window pixels, and which property said so — GetPositionWithinWindow is the one that is
	// documented to be in the same space as the cursor; the actual* properties are a fallback for builds without it.
	function rect(row) {
		try {
			if (typeof row.GetPositionWithinWindow === "function") {
				var p = row.GetPositionWithinWindow();
				var w = Number(row.actuallayoutwidth), h = Number(row.actuallayoutheight);
				if (p && isFinite(w) && isFinite(h) && w > 1 && h > 1) {
					return { x: Number(p[0]), y: Number(p[1]), w: w, h: h, how: "window" };
				}
			}
		} catch (e) { /* fall through */ }
		try {
			var x = Number(row.actualxpos), y = Number(row.actualypos);
			var w2 = Number(row.actuallayoutwidth), h2 = Number(row.actuallayoutheight);
			if (isFinite(x) && isFinite(y) && w2 > 1 && h2 > 1) return { x: x, y: y, w: w2, h: h2, how: "actual" };
		} catch (e) { /* no rect */ }
		return null;
	}

	function hoverStyle(row) {
		try { return typeof row.BHasHoverStyle === "function" ? !!row.BHasHoverStyle() : false; } catch (e) { return false; }
	}

	function overlayShown(row) {
		try {
			var ov = row.FindChildTraverse ? row.FindChildTraverse("Overlay") : null;
			if (!ok(ov) || !ov.IsVisible) return false;
			return !!ov.IsVisible();
		} catch (e) { return false; }
	}

	function inside(r, c) {
		return !!r && c && c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h;
	}

	// The one row the pointer is on, or null. Each signal is counted across ALL rows first: a single yes decides, and
	// two yeses (a stale rect, an overlay that is always drawn) decide nothing.
	function pointerRow() {
		var c = cursor(), i, r, hits;
		hits = [];
		for (i = 0; i < rows.length; i++) if (hoverStyle(rows[i].panel)) hits.push(rows[i]);
		if (hits.length === 1) return { hit: hits[0], how: "hover-style", cursor: c };
		if (hits.length > 1) return { hit: null, how: "hover-style x" + hits.length, cursor: c };
		hits = [];
		for (i = 0; i < rows.length; i++) if (overlayShown(rows[i].panel)) hits.push(rows[i]);
		if (hits.length === 1) return { hit: hits[0], how: "overlay", cursor: c };
		if (hits.length > 1) return { hit: null, how: "overlay x" + hits.length, cursor: c };
		if (c) {
			hits = [];
			for (i = 0; i < rows.length; i++) { r = rect(rows[i].panel); if (inside(r, c)) hits.push(rows[i]); }
			if (hits.length === 1) return { hit: hits[0], how: "cursor", cursor: c };
			if (hits.length > 1) return { hit: null, how: "cursor x" + hits.length, cursor: c };
		}
		return { hit: null, how: "", cursor: c };
	}

	// A tile's text, classified. The duration is the only label that looks like m:ss and is not the brawl round
	// average, which is always "0:00"; the souls figure is the only one ending in k. Nothing is required: a mini tile
	// carries a portrait and nothing else, and it is reported as such.
	function print(row) {
		var out = { dur: "", when: "", souls: "", result: "", hero: "" }, texts = [];
		(function walk(p, depth) {
			if (!p || depth > TEXT_DEPTH || texts.length > TEXT_NODES) return;
			try { var t = p.text ? String(p.text).trim() : ""; if (t) texts.push(t); } catch (e) { /* none */ }
			var n = 0;
			try { n = p.GetChildCount ? p.GetChildCount() : 0; } catch (e) { n = 0; }
			for (var i = 0; i < n; i++) { var c = null; try { c = p.GetChild(i); } catch (e) { c = null; } walk(c, depth + 1); }
		})(row, 0);
		for (var i = 0; i < texts.length; i++) {
			var t = texts[i];
			if (!out.dur && DUR.test(t) && t !== "0:00") { out.dur = t; continue; }
			if (!out.when && WHEN.test(t)) { out.when = t; continue; }
			if (!out.souls && SOULS.test(t)) { out.souls = t.toLowerCase(); continue; }
			if (!out.result && RESULT.test(t)) { out.result = t; continue; }
			if (!out.hero && !NOISE[texts[i].toLowerCase()] && !DUR.test(t) && !WHEN.test(t) && !SOULS.test(t)) out.hero = t;
		}
		return out;
	}

	// Whole thousands, as the tile prints them: "59k" -> 59, "1.5k" -> 1.5 is not a souls figure this build prints,
	// so a fractional reading is kept as-is and the companion decides. Nothing is sent when there is no number.
	function soulsNumber(raw) {
		var m = /^(\d{1,4})(?:[.,](\d))?k$/i.exec(String(raw || ""));
		if (!m) return "";
		return m[2] ? m[1] + "." + m[2] : m[1];
	}

	function tell(spot, where) {
		try {
			if (!ping) {
				ping = $.CreatePanel("Image", ctx(), "PSPointerPing");
				if (ping) {
					ping.hittest = false;
					ping.style.width = "1px";
					ping.style.height = "1px";
					ping.style.opacity = "0";
				}
			}
			if (!ping) return;
			seq = (seq + 1) % 100000;
			// The sequence number is not decoration: Panorama caches image urls by string, so the same url twice is a
			// cache hit and no request at all — and the same tile is hovered many times in a session.
			ping.SetImage(LOCAL + "/cursor?dur=" + encodeURIComponent(spot.dur) +
				"&souls=" + encodeURIComponent(soulsNumber(spot.souls)) +
				"&when=" + encodeURIComponent(spot.when) +
				"&res=" + encodeURIComponent(spot.result) +
				"&row=" + where.index + "&how=" + encodeURIComponent(spot.how || "") +
				"&n=" + seq);
		} catch (e) {
			say("could not reach the companion: " + e);
		}
	}

	function caps() {
		if (saidCaps) return;
		saidCaps = true;
		var names = ["BHasHoverStyle", "GetPositionWithinWindow", "IsVisible", "GetChildCount"];
		var seen = [];
		for (var i = 0; i < names.length; i++) {
			var row = rows.length ? rows[0].panel : null;
			var t = "n/a";
			try { t = row ? typeof row[names[i]] : "no row"; } catch (e) { t = "throw"; }
			seen.push(names[i] + "=" + t);
		}
		var g = "none";
		try {
			g = typeof GameUI === "undefined" || !GameUI ? "no GameUI"
				: typeof GameUI.GetCursorPosition === "function" ? "GetCursorPosition" : "GameUI without GetCursorPosition";
		} catch (e) { g = "throw"; }
		say("look:" + seen.join(" ") + " GameUI=" + g + " rows=" + rows.length);
	}

	function tick() {
		reindex(false);
		caps();
		var p = pointerRow();
		var hit = p.hit;
		var key = hit ? hit.owner + "#" + hit.index : "";
		if (hit && key !== lastKey) {
			lastKey = key;
			var spot = print(hit.panel);
			spot.how = p.how;
			say("pointer " + key + " " + (spot.hero || "?") + " " + (spot.dur || "no duration") + " " +
				(spot.souls || "no souls") + " " + (spot.when || "no date") + " " + (spot.result || "") + " (" + p.how + ")");
			// Only a tile that names a match is worth a request. A mini tile is a portrait, and the companion would
			// have nothing to resolve.
			if (spot.dur && spot.souls) tell(spot, hit);
			if (p.how !== saidKind) {
				saidKind = p.how;
				say("detected by " + p.how + (p.cursor ? " (pointer " + Math.round(p.cursor.x) + "," + Math.round(p.cursor.y) + ")" : ""));
			}
		} else if (!hit && lastKey) {
			lastKey = "";
		}
		// 5 Hz only while the pointer is inside a history container; 2 s otherwise, and that is a panel read, not a
		// request. Nothing here reaches the network except a hover that lands on a tile with numbers on it.
		$.Schedule(brisk ? EVERY : IDLE_EVERY, tick);
	}

	$.Schedule(1.0, tick);
})();

// ---------------------------------------------------------------------------------------------------------------
// THE ENGINE'S OWN WORD — and the reason none of the above has to guess.
//
// The tile's click is native, so no handler on the row can name the match. But the engine does: when a match's details
// are asked for, it dispatches `CitadelShowMatchDetails` with the match id to every Panorama context, and
// `CitadelMatchDetailsUpdated` with the same id about half a second later. Measured by the Observer HUD's own research
// on this engine (`observer_hud/docs/research/ENGINE.md` in Hantu-Raya/Deadlock-mods-collection), and used the same way
// by Deadlock-Custom-Match-History, which opens a match from an id with `$.DispatchEvent("CitadelShowMatchDetails", id)`.
//
// So this is the primary route and the pointer/fingerprint above is the fallback: an id that arrives from the engine
// needs no tile text, no pointer, and no resolution. It is claimed as a click, which is what it is — the person pressed
// a tile and the game said which match it was.
//
// Both registrations are guarded and both are logged, because neither is documented for this build: one that throws is
// reported once and the fallback carries the day. Registering for an *unhandled* event is what makes this a listener
// rather than a consumer — the game's own handling of the press is not touched.
(function () {
	"use strict";

	var LOCAL = "http://127.0.0.1:47615";
	var last = "";
	var seq = 0;
	var ping = null;
	var said = {};

	function say(text) { try { $.Msg("[2DPS-EVT] " + text); } catch (e) { /* no console */ } }

	// Every candidate name is asked for by name, and each answer is logged once: a name this build does not dispatch is
	// a registration that never fires, which is invisible unless it is said out loud.
	function listen(name) {
		try {
			if (typeof $.RegisterForUnhandledEvent !== "function") {
				say("RegisterForUnhandledEvent is not available; the event route is closed on this build");
				return;
			}
			$.RegisterForUnhandledEvent(name, function (a, b, c) {
				if (!said[name]) {
					said[name] = 1;
					say(name + " fired: args " + String(a) + " / " + String(b) + " / " + String(c));
				}
				// The id is the first argument that looks like one; the payload's exact shape is the thing being
				// learned here, so every plausible position is tried rather than assumed.
				var id = "";
				var all = [a, b, c];
				for (var i = 0; i < all.length && !id; i++) {
					var n = String(all[i] === undefined || all[i] === null ? "" : all[i]);
					if (/^[1-9]\d{5,19}$/.test(n)) id = n;
				}
				if (id) tell(id, name);
			});
			say("listening for " + name);
		} catch (e) {
			say("could not listen for " + name + ": " + e);
		}
	}

	function tell(id, how) {
		try {
			if (id === last) return;
			last = id;
			say("the game named match " + id + " (" + how + ")");
			if (!ping) {
				ping = $.CreatePanel("Image", $.GetContextPanel(), "PSEventPing");
				if (ping) {
					ping.hittest = false;
					ping.style.width = "1px";
					ping.style.height = "1px";
					ping.style.opacity = "0";
				}
			}
			if (!ping) return;
			seq = (seq + 1) % 100000;
			ping.SetImage(LOCAL + "/press?m=" + id + "&how=" + encodeURIComponent(how) + "&n=" + seq);
		} catch (e) {
			say("could not tell the companion: " + e);
		}
	}

	listen("CitadelShowMatchDetails");
	listen("CitadelMatchDetailsUpdated");
})();
