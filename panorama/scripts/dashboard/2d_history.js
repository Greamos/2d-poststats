// What do the Career tab's match-history rows actually contain?
//
// The page ships an empty <Panel id="MatchListing" /> and fills it by script, so whether a row knows its match
// id is only knowable at runtime. This probe walks that listing a few seconds after it appears and logs, per
// row: every child panel's id, its visible text (capped), its class, and any onactivate handler — the handler is
// where a "details" click normally carries the id, as CitadelProfileMatchHistoryNavigate(<id>).
//
// It also logs any 6-to-20 digit run it finds in a row's text or attributes, so a match id is identified by
// shape and not by hope. Once we know which of those is the id, the same script can note them to the local
// companion (the HUD hook already shows how: a hidden Image whose URL is a loopback GET).
//
// It changes nothing: no panel is created for display, no input is bound, and a missing listing is a log line.
(function () {
	"use strict";

	var SCAN_EVERY = 3.0;    // rows arrive asynchronously; this is a slow look, not a loop
	var rowsSeen = -1;       // so one listing is reported once, not every three seconds
	var ID_SHAPE = /\b[0-9]{6,20}\b/g;

	function say(text) {
		try { $.Msg("[2DPS-HIST] " + text); } catch (e) { /* no console */ }
	}

	function listing() {
		try {
			var here = $.GetContextPanel();
			if (here && here.FindChildTraverse) {
				var hit = here.FindChildTraverse("MatchListing");
				if (hit) return hit;
			}
			var up = here;
			while (up && up.GetParent && up.GetParent()) up = up.GetParent();
			if (up && up.FindChildTraverse) return up.FindChildTraverse("MatchListing");
		} catch (e) { /* not there yet */ }
		return null;
	}

	function handlerOf(p) {
		var out = "";
		try {
			if (p.GetAttribute) {
				out = String(p.GetAttribute("onactivate", "") || p.GetAttribute("ondoubleclick", "") || "");
			}
		} catch (e) { /* no attributes */ }
		if (!out) {
			try { out = String(p.onactivate || ""); } catch (e) { /* no property */ }
		}
		return out;
	}

	function numbersIn(text) {
		var out = [], m;
		ID_SHAPE.lastIndex = 0;
		while ((m = ID_SHAPE.exec(text)) !== null) out.push(m[0]);
		return out;
	}

	// One row, depth first, capped: an id lives either in a handler or in a label's text.
	function walk(p, depth, row) {
		if (!p || depth > 7) return;
		var id = "", cls = "", text = "", act = "";
		try { id = String(p.id || ""); } catch (e) { /* none */ }
		try { cls = String(p.GetAttribute ? (p.GetAttribute("class", "") || "") : ""); } catch (e) { /* none */ }
		try { text = p.text ? String(p.text).slice(0, 40) : ""; } catch (e) { /* none */ }
		act = handlerOf(p);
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
			walk(child, depth + 1, row);
		}
	}

	function look() {
		try {
			var list = listing();
			if (!list) {
				say("no MatchListing on this page");
			} else {
				var rows = 0;
				try { rows = list.GetChildCount ? list.GetChildCount() : 0; } catch (e) { rows = 0; }
				if (rows !== rowsSeen) {
					rowsSeen = rows;
					say("listing has " + rows + " row(s)");
					// Three is enough to learn the shape; more only lengthens the log.
					for (var i = 0; i < Math.min(rows, 3); i++) {
						var row = null;
						try { row = list.GetChild(i); } catch (e) { row = null; }
						walk(row, 0, i);
					}
				}
			}
		} catch (e) {
			say("probe failed: " + e);
		}
		$.Schedule(SCAN_EVERY, look);
	}

	$.Schedule(2.5, look);
})();
