// 2D-POSTSTATS — read the game's own post-game screen, and hand it to the panel.
//
// WHY THIS FILE EXISTS. The map draws a match out of documents, and those documents came from
// api.deadlock-api.com, whose Steam bucket is two requests an hour. When that window was spent, the panel opened with
// twelve empty rows while the game's own scoreboard — one panel behind it — was showing every number. So this script
// takes the numbers from the panels instead: nothing here asks a provider, and nothing here needs one.
//
// HOW A NUMBER IS READ. A scoreboard row's figures are a *bound string*: Panorama resolves dialog variables such as
// {i:net_worth} against the row the label sits in. So one hidden Label per row, whose text is the token string, turns
// the whole row into text this script can split — the exact mechanism the Detailed PostGame board uses, and the reason
// the ceiling is Valve's token list rather than that mod's seven fields. The ids below (`N2DBinds`, `N2DBind`) are
// deliberately *not* the ones the board uses (`NSBinds`, `NSBind`): two scripts reading the same row must not share a
// holder, or one would read the other's label and each would fight over what it says.
//
// WHAT IT DELIVERS, AND WHAT IT DOES NOT. The board: twelve rows, hero, souls, K/D/A, player damage, objective damage,
// healing, MVP, the account id behind each name, both teams' totals and the result. Not the band: the graph's columns
// are only visible one hover at a time, so the per-time series is not in this document and `_capture.note` says so
// rather than letting a reader assume a missing band means a lost one. `tools/capture_from_log.py` already rebuilds
// those columns from the board's own log lines, and the helper serves whichever document it has.
//
// THE TRANSFER. The board becomes a shared global (`$.PS2DBoard`), which `2d_poststats.js` reads while it builds the
// panel URL and packs into that URL's query — the panel is created by this same script, so the board and the URL are
// one act and no channel is needed between them. This replaced a sliced `Image` request to a local companion on
// 127.0.0.1:47615, which worked and delivered the board to a helper that was retired on 2026-12-16: with no helper the
// read succeeded, logged twelve rows, and nothing reached the screen.

var N2D = (function () {
	"use strict";

	var TAG = "[2NATIVE]";
	var POLL_S = 1.5;   // the page fills asynchronously; a walk per frame would walk the screen every frame
	var TRIES = 40;     // about a minute of looking, which is longer than the native page takes to settle

	// The seven stats a row publishes, and the token each one is read from. `heal` is healing *and* barrier in the
	// stock figure, which is why the split below is read too: the page wants the two apart.
	var STATS = [
		["souls", "{i:net_worth}"],
		["kills", "{i:player_kills}"],
		["deaths", "{i:player_deaths}"],
		["assists", "{i:player_assists}"],
		["pdmg", "{i:player_dmg}"],
		["odmg", "{i:obj_dmg}"],
		["heal", "{i:player_healing}"]
	];
	// Then the extras, in the order the parse below expects them. `player_dmg_taken` is last because it is the one
	// token this project has never seen bound anywhere: if it does not exist the row is still usable, so it is read as
	// optional and comes back empty rather than spoiling a board that is otherwise complete.
	var EXTRA = [
		"{i:hero_id}", "{s:match_id}", "{s:match_minutes}", "{s:match_seconds}",
		"{i:player_healing_healing}", "{i:player_healing_barriering}", "{i:player_dmg_taken}"
	];
	var PARTS = STATS.length + EXTRA.length;

	var bindText = (function () {
		var out = [];
		for (var i = 0; i < STATS.length; i++) out.push(STATS[i][1]);
		for (var j = 0; j < EXTRA.length; j++) out.push(EXTRA[j]);
		return out.join("|");
	})();

	var sent = {};        // signature -> 1: a board is sent once, not once per poll
	var named = "";       // the engine's own word for which match this is, for the log line
	var watchTimer = null;

	function ok(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
	function say(msg) { $.Msg(TAG + " " + msg); }
	// "36,028" and "1 234" are text; the number is the digits. Same rule the board uses.
	function num(text) {
		var n = parseInt(String(text === undefined || text === null ? "" : text).replace(/[^0-9-]/g, ""), 10);
		return isFinite(n) ? n : 0;
	}

	// The page this script was included into. The context panel is usually the page root, but walking for the
	// paneltype costs nothing and cannot be wrong — the board's own lookup does the same thing for the same reason.
	function page() {
		var panel = $.GetContextPanel();
		while (ok(panel) && panel.paneltype !== "CitadelPostGameNew") panel = panel.GetParent();
		return ok(panel) ? panel : null;
	}

	// The engine names the match behind a click, and it does so even when Valve's own match-details throttle leaves
	// every #MatchID label empty. It is not the source this document is built from — a row's {s:match_id} is, because
	// it belongs to the numbers being sent — but it is the earliest name for the match, and worth a line in the log.
	try {
		$.RegisterForUnhandledEvent("CitadelShowMatchDetails", function (a, b) {
			var text = String(a !== undefined && a !== null ? a : b);
			if (!/^[1-9]\d{5,19}$/.test(text) || named === text) return;
			named = text;
			say("the engine named match " + text);
		});
	} catch (e) {
		say("the engine's id event is not available here: " + e);
	}

	// One hidden Label in a row, whose text is the token string. Created once and left alone: it resolves in the
	// frame it is created and keeps resolving, so the next pass reads it without rebuilding anything.
	function bindRow(row) {
		var holder = row.FindChild("N2DBinds");
		if (!ok(holder)) {
			holder = $.CreatePanel("Panel", row, "N2DBinds", { hittest: "false" });
			if (!ok(holder)) return null;
			holder.style.width = "0px";
			holder.style.height = "0px";
			holder.style.opacity = "0";
			$.CreatePanel("Label", holder, "N2DBind", { text: bindText, hittest: "false" });
		}
		return holder.FindChild("N2DBind");
	}

	// A row as numbers, or null when it is not readable yet. A token that has not resolved still reads as its own
	// "{i:...}" text, so a part containing a brace is the signal to wait for the next pass rather than to store a
	// board with a brace where a number should be.
	function readRow(row) {
		var label = bindRow(row);
		if (!ok(label)) return null;
		var parts = String(label.text).split("|");
		if (parts.length !== PARTS) return null;
		var at = STATS.length, one = {}, i;
		for (i = 0; i < at; i++) {
			if (parts[i].indexOf("{") >= 0) return null;
			one[STATS[i][0]] = num(parts[i]);
		}
		// The extras are allowed to be unresolved: a missing token there costs one field, not the row.
		function extra(index) {
			var text = String(parts[at + index] === undefined ? "" : parts[at + index]);
			return text.indexOf("{") >= 0 ? "" : text;
		}
		var account = "", personaname = "";
		try {
			var name = row.FindChildTraverse("PlayerName");
			if (ok(name)) {
				account = String(name.accountid === undefined || name.accountid === null ? "" : name.accountid);
				// THE SCOREBOARD NAMES ITS OWN PLAYERS, and that name is a per-match fact the provider is
				// otherwise asked for — /players/steam, one call per board. Reading it here is what lets a
				// match drawn from the game need nothing but the game.
				personaname = String(name.text === undefined || name.text === null ? "" : name.text);
			}
		} catch (e) { account = ""; personaname = ""; }
		return {
			stats: one,
			hero: num(extra(0)),
			match: extra(1),
			minutes: num(extra(2)),
			seconds: num(extra(3)),
			healing: num(extra(4)),
			barrier: num(extra(5)),
			taken: num(extra(6)),
			account: account,
			personaname: personaname,
			mvp: row.BHasClass("MVP_Rank1") ? 1 : row.BHasClass("MVP_Rank2") ? 2 : row.BHasClass("MVP_Rank3") ? 3 : 0,
			totals: row.BHasClass("TotalsRow")
		};
	}

	// One team's six rows and its totals row. The board's rule, kept: a team is readable when every child of
	// #TeamPlayers parses, so half a scoreboard is never reported as a whole one.
	function readTeam(scoreboard, index) {
		var team = scoreboard.FindChildTraverse("Team" + index);
		var players = ok(team) ? team.FindChildTraverse("TeamPlayers") : null;
		if (!ok(players)) return null;
		var rows = [], totals = null, kids = players.Children();
		for (var i = 0; i < kids.length; i++) {
			var row = kids[i];
			var one = readRow(row);
			if (!one) return null;
			if (one.totals) totals = one;
			else if (one.hero > 0) rows.push(one);
			else return null;
		}
		if (!totals || rows.length === 0) return null;
		return { win: team.BHasClass("IsWinningTeam"), rows: rows, totals: totals };
	}

	// The whole board, or null while any of it is still filling in.
	function readMatch(scoreboard) {
		var one = readTeam(scoreboard, 1), two = readTeam(scoreboard, 2);
		if (!one || !two) return null;
		if (!one.rows.length || !two.rows.length) return null;
		var first = one.rows[0];
		if (!first.match) return null;
		return { id: first.match, duration: first.minutes * 60 + first.seconds, teams: [one, two] };
	}

	// The document the page already knows how to draw: the same shape `tools/capture_from_log.py` writes, so the two
	// producers are interchangeable and the page needs no second reader.
	//
	// `player_slot` is the provider's convention — 0..5 for the first team, 6..11 for the second — because that is the
	// slot a replay's positions and a row's teammates are keyed by. `player_damage_taken` is the one figure left out
	// deliberately: the screen publishes a team total, and filling every player with the team's number would look like
	// data rather than the absence of it.
	function document(match) {
		var players = [], score = [0, 0], winning = 0;
		for (var t = 0; t < 2; t++) {
			var team = match.teams[t];
			score[t] = team.totals.stats.kills;
			if (team.win) winning = t;
			for (var s = 0; s < team.rows.length; s++) {
				var row = team.rows[s];
				var one = {
					account_id: num(row.account),
					hero_id: row.hero,
					player_slot: t * 6 + s,
					team: t,
					net_worth: row.stats.souls,
					kills: row.stats.kills,
					deaths: row.stats.deaths,
					assists: row.stats.assists,
					mvp_rank: row.mvp,
					player_damage: row.stats.pdmg,
					objective_damage: row.stats.odmg,
					player_healing: row.healing + row.barrier
				};
				// Absent stays absent: a row whose name label never filled is written without the key rather than
				// with an empty string, so a reader can tell "the screen said nothing" from "the name is blank".
				if (row.personaname) one.personaname = row.personaname;
				players.push(one);
			}
		}
		return {
			match_info: {
				match_id: num(match.id),
				duration_s: match.duration,
				winning_team: winning,
				team_score: score,
				players: players
			},
			_capture: {
				source: "2d_native.js",
				at: Date.now(),
				players: players.length,
				timeline_columns: 0,
				note: "Read from the game's own post-game scoreboard by 2d_native.js. The board is here; the per-time " +
					"band is not, because the graph's columns are only visible one hover at a time. No provider was asked."
			},
			timeline: []
		};
	}

	function send(id, doc) {
		/* WHERE THIS GOES NOW. It used to go to a local companion on 127.0.0.1:47615, in query-string parts on an
		   Image request, and that was the whole delivery: the helper stored the capture and served it back as the
		   match's document. The companion is retired (2026-12-16), so on a machine without one the board was read,
		   logged — `the board is readable: match … 12 rows` — and then thrown away, which is the one thing a reader
		   could not see: the panels had every number and the map said "no source".

		   The delivery is the SHARED GLOBAL, and it is enough because the two files travel together:
		   `2d_poststats.js` reads `$.PS2DBoard` while it builds the panel URL and puts the board in the query
		   (compact, ~1 KB a match), and the page decodes it into the document shape it already draws. No helper, no
		   provider, no replay, and nothing written anywhere. A Panorama global is the one thing that crosses between
		   two scripts in one layout (FINDINGS §20), which is why this is a global and not an event. */
		var at = Date.now();
		try {
			$.PS2DBoard = { id: String(id), at: at, doc: doc };
		} catch (e) {
			say("the shared global refused the board: " + (e && e.message ? e.message : e));
		}
		say("the board is in hand for match " + id + "; the panel's URL carries it");
	}

	// The board is ready when both teams parse and the match names itself. One signature per match and roster, so a
	// second press of the button, or a re-render of the page, does not send the same document again.
	function attempt(tries) {
		watchTimer = null;
		var root = page();
		var scoreboard = ok(root) ? root.FindChildTraverse("Scoreboard") : null;
		if (ok(scoreboard)) {
			var match = readMatch(scoreboard);
			if (match) {
				var key = match.id + ":" + match.teams[0].rows.length + "/" + match.teams[1].rows.length;
				if (!sent[key]) {
					sent[key] = 1;
					say("the board is readable: match " + match.id + ", " +
						(match.teams[0].rows.length + match.teams[1].rows.length) + " rows, " +
						Math.floor(match.duration / 60) + " min");
					send(match.id, document(match));
				}
				return;
			}
		}
		if (tries <= 0) {
			say("no settled board after about a minute; leaving it (" + (named || "no match id yet") + ")");
			return;
		}
		watchTimer = $.Schedule(POLL_S, function () { attempt(tries - 1); });
	}

	say("waiting for the scoreboard to fill" + (named ? " (the engine named match " + named + ")" : ""));
	attempt(TRIES);

	return { attempt: function () { attempt(TRIES); } };
})();
