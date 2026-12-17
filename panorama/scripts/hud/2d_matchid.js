// Which match is being played, recorded for later — not fetched while it is being played.
//
// The client publishes the match id in ONE place during a match: the label #ClientServerDebugStats in
// citadel_hud_and_db_overlay.xml, filled with "MATCH: <id>" (and 0 for a local match — bots, sandbox, hideout).
// Panorama cannot reach the network, so the id is handed over the way this project already hands over matches:
// a hidden Image panel whose URL is a loopback GET.
//
// WHY /note AND NOT /seen: nothing about a live match can be fetched. The provider ingests a match after it ends
// and Valve publishes the replay then too, so a fetch during play only produces 404s. This hook therefore only
// RECORDS the id; the companion schedules the pull for when the data is actually there.
//
// Nothing here draws, reads input, or changes the HUD. If the label is absent or the companion is not running,
// every call is a no-op and the match is unaffected.
(function () {
	"use strict";

	var LOCAL = "http://127.0.0.1:47615";
	var POLL = 2.0;          // in a match: one Localize plus a text compare, and the panel is remembered
	// NOT IN A MATCH, LOOK LESS OFTEN. Finding the label costs a walk of the whole HUD tree when it is not there, and
	// that is the only expensive thing this script does: on the menus it used to pay it every two seconds, forever.
	// Ten seconds is still three looks a minute, and the id it is waiting for cannot appear in between without a map
	// load, which rebuilds this layout anyway.
	var POLL_IDLE = 10.0;
	// AND ONCE THE ID IS RECORDED, THE ONLY NEWS LEFT IS THE NEXT MATCH. A match lasts twenty minutes or more, so
	// ten seconds late is still early for the one that follows, and this is the difference between 1 800 looks an
	// hour and 360. The two-second cadence stays only while nothing has been recorded yet, which is the one window
	// where the id can arrive and matter.
	var POLL_SET = 10.0;
	var found = null;        // the label panel, once found: a search per tick was the cost
	var last = "";           // the last id told to the companion, so one match is one announcement
	var ping = null;
	var seq = 0;
	var saidIdle = false;
	// DIAGNOSTIC, ONE LINE, THEN OFF. `#ClientServerDebugStats` is read in two ways below — `$.Localize("{s:match_id}")`
	// and the "MATCH: <id>" text — and neither has ever been seen from outside. This prints both once, at the first look
	// that finds the label WITH something in it: at layout load the label exists and is empty, so dumping the first find
	// would answer nothing. Set DUMP to false (or delete this line and dumpLabel) once the label is known.
	var DUMP = true;                 // diagnostic: remove or set false once the shape is known
	var dumped = false;              // one dump per layout
	var saidEmpty = false;

	function say(text) {
		try { $.Msg("[2DPS-HUD] " + text); } catch (e) { /* no console */ }
	}

	// The label lives in this layout's own context, but be forgiving: walk up first, then look down.
	function search() {
		try {
			var here = $.GetContextPanel();
			if (here && here.FindChildTraverse) {
				var hit = here.FindChildTraverse("ClientServerDebugStats");
				if (hit) return hit;
			}
			var up = here;
			while (up && up.GetParent && up.GetParent()) up = up.GetParent();
			if (up && up.FindChildTraverse) return up.FindChildTraverse("ClientServerDebugStats");
		} catch (e) { /* not there yet */ }
		return null;
	}

	// The label is looked up once and remembered: a live match rebuilds the layout, so a remembered panel that goes
	// invalid is the signal to look again, and nothing else is.
	function label() {
		try {
			if (found && found.IsValid && found.IsValid()) return found;
		} catch (e) { found = null; }
		found = search();
		return found;
	}

	// "{s:match_id}" is the token the client fills; the rendered text is the fallback. "0" is a local match
	// with no id at all, and is treated as "no match" rather than as match zero.
	function matchId() {
		var l = label();
		if (!l) return "";
		var id = "";
		try { id = String($.Localize("{s:match_id}", l) || ""); } catch (e) { id = ""; }
		if (!/^[1-9]\d*$/.test(id)) {
			var m = /MATCH:\s*(\d+)/.exec(String(l.text || ""));
			id = m && m[1] !== "0" ? m[1] : "";
		}
		return id;
	}

	function tell(id) {
		try {
			if (!ping) {
				ping = $.CreatePanel("Image", $.GetContextPanel(), "PSMatchPing");
				if (ping) {
					ping.hittest = false;
					ping.style.width = "1px";
					ping.style.height = "1px";
					ping.style.opacity = "0";
				}
			}
			if (!ping) return;
			seq = (seq + 1) % 100000;
			// The sequence number is not decoration: Panorama caches image urls by string, so the same url
			// twice is a cache hit and no request at all.
			ping.SetImage(LOCAL + "/note?m=" + id + "&n=" + seq);
			say("match " + id + " recorded; the companion pulls it when it exists");
		} catch (e) {
			say("could not reach the companion: " + e);
		}
	}

	// `dump: label text "<text>" localize "<$.Localize(\"{s:match_id}\", l)>"` — the two readings side by side, so the next
	// session knows which one carries the id (and whether the other is empty, or the token).
	function dumpLabel(l) {
		if (!DUMP || dumped) return;
		dumped = true;
		try {
			var text = "<notext>", localize = "<threw>";
			try { text = String(l.text === undefined || l.text === null ? "" : l.text); } catch (e) { text = "<notext>"; }
			try { localize = String($.Localize("{s:match_id}", l) || ""); } catch (e) { localize = "<threw " + e + ">"; }
			say('dump: label text "' + text + '" localize "' + localize + '"');
		} catch (e) {
			say("dump: failed: " + e);
		}
	}

	function tick() {
		var l = label();
		if (l && !dumped) {
			var seen = "", token = "";
			try { seen = String(l.text === undefined || l.text === null ? "" : l.text); } catch (e) { seen = ""; }
			try { token = String($.Localize("{s:match_id}", l) || ""); } catch (e) { token = ""; }
			if (seen || token) dumpLabel(l);
			else if (!saidEmpty) {
				saidEmpty = true;
				say("dump: the label is there and empty; the dump waits for its text");
			}
		}
		var id = l ? matchId() : "";
		if (id && id !== last) {
			last = id;
			tell(id);
		} else if (!l && !saidIdle) {
			// Once, so a session that never finds the label says so instead of being silently slow.
			saidIdle = true;
			say("no #ClientServerDebugStats on this layout; looking every " + POLL_IDLE + " s");
		}
		$.Schedule(id ? POLL_SET : (l ? POLL : POLL_IDLE), tick);
	}

	$.Schedule(1.0, tick);
})();
