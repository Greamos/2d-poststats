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
	var POLL = 2.0;          // the label changes once per match, so this is a slow watch, not a loop
	var last = "";           // the last id told to the companion, so one match is one announcement
	var ping = null;
	var seq = 0;

	function say(text) {
		try { $.Msg("[2DPS-HUD] " + text); } catch (e) { /* no console */ }
	}

	// The label lives in this layout's own context, but be forgiving: walk up first, then look down.
	function label() {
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

	function tick() {
		var id = matchId();
		if (id && id !== last) {
			last = id;
			tell(id);
		}
		$.Schedule(POLL, tick);
	}

	$.Schedule(1.0, tick);
})();
