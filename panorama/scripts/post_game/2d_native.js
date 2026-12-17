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
// healing, MVP, the account id behind each name, both teams' totals and the result. The band — the team-0 soul lead at
// each stock graph column — is NOT in this document, and it is not a lost series either: `timeline` is empty because the
// document shape is the one `tools/capture_from_log.py` writes. It is read, but it is delivered beside the document
// rather than inside it, as `$.PS2DBoard.band` and `$.PS2DBoard.sources` (see "THE BAND AND THE SOULS BY SOURCE" below),
// because it is read in a second pass *after* the board: a graph column carries no value, so each one has to be hovered
// and its tooltip read, one frame per column. The URL builder in `2d_poststats.js` reads whatever that pass has finished
// with by the time the button is pressed, and writes nothing at all when it has finished with nothing.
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
	var IDLE_S = 1.0;      // how often the page's own visibility is read while this mod is idle
	var IDLE_HIDDEN_S = 3.0;   // and while it is hidden: in a match the page is not up, and this is the whole cost
	var IDLE_WAKE_MS = 5000;   // the slowest a page that is up with nothing in hand is re-armed on its own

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

	var sent = {};        // signature -> 1: a board is sent once per match, not once per poll
	var named = "";       // the engine's own word for which match this is, for the log line
	var watchTimer = null;
	// THE PAGE IS RE-USED BETWEEN MATCHES, so this script body runs ONCE per session and everything below has to be able
	// to arm again by itself. The first real session proved what happens otherwise (2026-12-17): the layout loaded before
	// match 155574694, the reader worked for it, and the next match — ended at 01:38:51, pressed at 01:39:18 — produced
	// not one line from this file, because nothing re-ran the arm. So: two engine events and a page-visibility look call
	// wake(), which cancels any chain and arms again (see the bottom of this file).
	var idleTimer = null;  // the once-a-second look at PageVisible
	var pageCache = null;  // the host page panel; a tree walk per second for it would be a walk for nothing
	var scoreCache = null;  // the scoreboard under it, found once per page rather than once per look
	var visible = false;   // the page's own PageVisible class, as last read
	var lastWake = 0;      // ms of the last wake: the idle look never wakes more often than IDLE_WAKE_MS

	function ok(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
	function say(msg) { $.Msg(TAG + " " + msg); }
	// "36,028" and "1 234" are text; the number is the digits. Same rule the board uses.
	function num(text) {
		var n = parseInt(String(text === undefined || text === null ? "" : text).replace(/[^0-9-]/g, ""), 10);
		return isFinite(n) ? n : 0;
	}

	// A FAULT IS SAID ONCE PER PASS. The graphs pass meets the same unreadable shape at every column of forty, and forty
	// copies of one sentence is a log nobody reads; the first one, with the column it happened at, is the diagnosis.
	function once(key, msg) {
		if (saidOnce[key]) return false;
		saidOnce[key] = 1;
		say(msg);
		return true;
	}

	// The page this script was included into. The context panel is usually the page root, but walking for the
	// paneltype costs nothing and cannot be wrong — the board's own lookup does the same thing for the same reason.
	function page() {
		if (ok(pageCache)) return pageCache;
		var panel = $.GetContextPanel();
		while (ok(panel) && panel.paneltype !== "CitadelPostGameNew") panel = panel.GetParent();
		pageCache = ok(panel) ? panel : null;
		return pageCache;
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
		// THE PLAYER'S COLOUR, AND IT IS THE ONLY NAME A GRAPH TOOLTIP ROW HAS. A tooltip row is a #ColorBar colour, a
		// #HeroImage with no heroid and two numbers (FINDINGS.md §46; the client's own dump of 2026-12-17 15:26), so the
		// colour is the identity the band and the souls by source are summed by — and the scoreboard row carries the same
		// swatch, beside the team this row already knows it belongs to. Read HERE, where the row's own panels are read,
		// rather than from another function reaching into the tree. Absent is empty and drops nothing: it only means this
		// player cannot be named by colour.
		var colour = "";
		try {
			var swatch = row.FindChildTraverse("PlayerColor");
			if (ok(swatch)) colour = String(swatch.style.backgroundColor || "").toUpperCase();
		} catch (e) { colour = ""; }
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
			colour: colour,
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
		var players = [], score = [0, 0], winning = -1, winners = 0;
		for (var t = 0; t < 2; t++) {
			var team = match.teams[t];
			score[t] = team.totals.stats.kills;
			if (team.win) { winning = t; winners++; }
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
		// A result nobody stated is unknown, not team 0: `-1` is what the URL format says for it. One team carrying
		// `IsWinningTeam` names the winner; neither carrying it, or both, names nobody.
		if (winners !== 1) winning = -1;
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
					"band is not in this document, because a graph column's numbers exist only in the tooltip its hover " +
					"opens — it is read in a second pass and travels beside this document as $.PS2DBoard.band. No " +
					"provider was asked."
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
		   (compact: ~700 characters a board, ~1.3 KB with the band and the souls by source), and the page decodes it
		   into the document shape it already draws. No helper, no provider, no replay, and nothing written anywhere.
		   A Panorama global is the one thing that crosses between two scripts in one layout (FINDINGS §20), which is
		   why this is a global and not an event. */
		var at = Date.now();
		try {
			$.PS2DBoard = { id: String(id), at: at, doc: doc };
		} catch (e) {
			say("the shared global refused the board: " + (e && e.message ? e.message : e));
		}
		// True as written, which it was not before: this only puts the board in the shared global, and no URL exists yet. A
		// URL built from now on — the next press, or the delivery a page can ask for — is the one that carries it.
		say("the board is in hand for match " + id + "; any URL built from now on carries it");
	}

	// =========================== THE BAND AND THE SOULS BY SOURCE ===========================
	//
	// WHY THIS IS A SECOND PASS. The Graphs screen draws one bare Panel per sample and puts no value on it: no attribute,
	// no bound label, nothing a walk can read. The numbers behind a column exist only in the tooltip that the column's own
	// `onmouseover` opens, so reading the series means hovering every column in turn and reading the tooltip it opens —
	// one frame per column, forty-odd frames. That cannot live inside the walk above, which finishes in one pass and has
	// to finish before the button is pressed. So the walk reads the board, this reads the graphs afterwards, writes what
	// it found into the same `$.PS2DBoard`, and `2d_poststats.js` takes whatever is there when the press comes. A press
	// made in the second before this finishes simply carries no band, which is a state the page already draws.
	//
	// WHERE THE MECHANISM COMES FROM. `mods/detailed-postgame` reads these same columns the same way — `hover()`,
	// `readTip()`, `graphType()`, `graphTypeId()` in its `pg_board.js` — live-verified on clients 6861/6864, and its
	// notes record the two facts this file depends on: the stock graphs have 40 evenly spaced columns with no per-minute
	// data anywhere else, and a column's only readable numbers are its tooltip's. Nothing here is new engine knowledge.
	//
	// WHAT IT COSTS ON SCREEN, SAID PLAINLY. The pass switches the Graphs screen's type dropdown, switches its team/player
	// toggle, opens the stock tooltip once per column, hides it again, and puts the dropdown back. On a page the reader may
	// be looking at, that is a visible second or two of the graph changing under them. It runs once per match, after the
	// board is in hand, and only when there is a board to extend.
	//
	// EVERY FAILURE IS EMPTY, AND NOTHING IS EVER GUESSED. No `#Graphs`, no columns, a tooltip that does not parse, a
	// column that does not answer within a few frames, two team rows that cannot be told apart (a Street Brawl ends every
	// player on one soul total, so neither row is "team 0"): each of those voids its field. A band with one column missing
	// is not shortened — the page draws it in column order, so a dropped column would move every later one and draw a lead
	// that never happened. The band is every column or nothing. The souls by source are not all-or-nothing, because each
	// entry carries its own slot and a missing player costs that player, not the field.
	var TIP_ID = "PostGameGraphTooltip";
	var FRAME_TRIES = 8;         // a tooltip fills a frame or two after its hover; eight frames unanswered is a miss
	var TEAM_TOLERANCE = 0.005;  // the graph's last column can differ from the totals row by a few souls (live: 1 in 171,451)
	var SHOWN_CLASS = "TooltipVisible";
	// THE TOOLTIP'S SHAPE, from the client's own dump of 2026-12-17 15:26 (FINDINGS.md §46). It has NO row class, NO
	// `.ValueLabel` and NO `.MatchTime`: every node under `Contents` is unnamed but for the container ids, so a row is
	// identified by what it is MADE OF — a container holding a #ColorBar and a #HeroImage, then its texts — and the clock
	// row is the one whose only child is a clock. The stock reference (`pg_board.js`) keys on `.Row`/`.ValueLabel`, which
	// another client may still draw; so the token parse below stays, as the fallback, and the log says which reader
	// answered. Nothing here may assume twelve rows: a player on zero is left out of the tooltip entirely.
	var TIP_CONTENTS = "Contents";   // the tooltip's own container for the rows, straight from the dump
	var TIP_BAR = "ColorBar";        // the player's colour, inline: the identity a row carries
	var TIP_HERO = "HeroImage";      // the hero art; `heroid` is absent on this client, so it is a bonus, never the identity
	// [localization token, English label, the id seen live on client 6864] — the ids are the engine's and may move, so the
	// label is asked for first and this is only the answer when the dropdown cannot be read.
	var TYPE_SOULS = ["#Citadel_GraphType_NetWorth", "Souls Collected", 0];
	var TYPE_SOURCES = ["#Citadel_GraphType_SoulsBySource", "Souls by Source", 4];

	// WHAT THE GRAPH LOOKS LIKE, READ ONCE AND PUT BACK ONCE. The owner sees the stock graph rebuild three times while the
	// pass swaps pages, because every `setSelected` rebuilds it — including the ones that set what is already set. So the
	// pass reads the state before it touches anything, writes only when the state differs, and puts the recorded state back
	// on every way out. `saved` is what the reader had; `now` is what we believe is showing.
	var kindState = { saved: "", now: "", changed: false };
	var viewState = { saved: null, now: null, changed: false };   // true = team, false = player, null = not known yet

	// The label a type spec wants, localized when the client localizes it and its English name otherwise.
	function typeName(spec) {
		var text = "";
		try { text = String($.Localize(spec[0])); } catch (e) { text = ""; }
		if (!text || text.indexOf("#") === 0) text = spec[1];
		return text;
	}

	// The id of a type by its own label, from the dropdown's menu. -1 when the menu cannot name it, which is the caller's
	// cue to say so rather than set something else.
	function idForLabel(graphs, label) {
		try {
			var dd = graphs.FindChildTraverse("TypeDropDown");
			var menu = ok(dd) && dd.AccessDropDownMenu ? dd.AccessDropDownMenu() : null;
			if (!ok(menu)) return -1;
			var want = String(label || "").toUpperCase();
			if (!want) return -1;
			var kids = menu.Children();
			for (var i = 0; i < kids.length; i++) {
				var hit = /^type_(\d+)$/.exec(String(kids[i].id || ""));
				if (hit && labelText(kids[i]).toUpperCase() === want) return Number(hit[1]);
			}
		} catch (e) { /* the caller reports it */ }
		return -1;
	}

	function currentKind(graphs) {
		var dd = ok(graphs) ? graphs.FindChildTraverse("TypeDropDown") : null;
		return ok(dd) ? labelText(dd) : "";
	}

	// WRITE ONLY IF IT DIFFERS. Returns whether it wrote.
	function chooseType(graphs, spec) {
		var want = typeName(spec);
		var now = currentKind(graphs);
		if (now && want && now.toUpperCase() === want.toUpperCase()) {
			kindState.now = now;
			if (DUMP) say("dump: type: already \"" + now + "\"; not changed");
			return false;
		}
		var id = idForLabel(graphs, want);
		if (id < 0) {
			say("type: the dropdown's menu does not name \"" + want + "\"; left as it is");
			return false;
		}
		if (!setType(graphs, id)) {
			say("type: setSelected(type_" + id + ") for \"" + want + "\" threw; left as it is");
			return false;
		}
		kindState.now = want;
		kindState.changed = true;
		if (DUMP) say("dump: type: set \"" + want + "\" (type_" + id + ") — the row count is the evidence");
		return true;
	}

	// THE SAME RULE FOR THE VIEW: press only when the state we believe is not the one this step wants, and remember what we
	// believe afterwards. `viewState.now` is set from the tooltip's row count (2 = team) or from our own press.
	function changeView(graphs, want, why) {
		if (viewState.now === want) {
			if (DUMP) say("dump: view: already " + (want ? "team" : "player") + "; not pressed (" + why + ")");
			return false;
		}
		if (!pressSwitchPage(graphs, why)) return false;
		viewState.now = want;
		viewState.changed = true;
		return true;
	}

	// PUT IT BACK, ON EVERY WAY OUT. Only what we changed, and only when the reader's state differs from where we left it.
	function restoreGraph(graphs) {
		if (!ok(graphs)) return;
		if (kindState.changed && kindState.saved && String(kindState.now).toUpperCase() !== String(kindState.saved).toUpperCase()) {
			var id = idForLabel(graphs, kindState.saved);
			if (id >= 0 && setType(graphs, id)) {
				kindState.now = kindState.saved;
				say("type: restored \"" + kindState.saved + "\"");
			} else {
				say("type: could not restore \"" + kindState.saved + "\" (the menu does not name it); it is left on \"" +
					kindState.now + "\"");
			}
		}
		if (viewState.saved !== null && viewState.now !== null && viewState.now !== viewState.saved) {
			if (pressSwitchPage(graphs, "restore the view the reader had")) {
				viewState.now = viewState.saved;
				say("view: restored " + (viewState.saved ? "team" : "player"));
			} else {
				say("view: could not restore " + (viewState.saved ? "team" : "player") + "; it is left in " +
					(viewState.now ? "team" : "player"));
			}
		}
	}

	// ================================ ONE-SHOT DIAGNOSTIC DUMP ================================
	//
	// WHAT THIS IS FOR, AND THAT IT IS TEMPORARY. Two live sessions have read "no parsable tooltip" out of the graphs pass
	// without being able to say whether `PostGameGraphTooltip` exists on this client at all, how many child rows it has, or
	// what their text is: the F6 debugger shows that to whoever is at the machine and to nobody else. This dumps it to
	// console.log instead — once per page show, three dumps in all — and it exists to answer one question.
	//
	// TURN IT OFF: set DUMP to false (or delete this block and the three call sites) once the shape is known. It reads
	// panels and logs; it keeps no state anything else consults, it schedules nothing, and it cancels nothing.
	var DUMP = true;             // diagnostic: remove or set false once the shape is known
	var DUMP_MAX = 700;          // lines per page show: this round dumps three deep trees, so 400 was too few
	var dumped = { root: false, tooltip: false, canvas: false, switch: false, replay: false, switchPage: false, switchRows: false, pressed: false };
	var dumpedLines = 0;
	var DUMP_DEPTH = 8;          // a panel tree is deeper than it is interesting; the sibling board stops at 8 as well

	// A line per node: depth as "··", then the id, then the class attribute when it reads, then — for a Label only — its
	// text. Every panel call is inside its own try: a dump that throws is worse than no dump, because it takes the rest of
	// the frame's work with it.
	function dumpLine(panel, level) {
		var out = "", i;
		for (i = 0; i < level; i++) out += "··";
		var id = "";
		try { id = panel.id === undefined || panel.id === null ? "" : String(panel.id); } catch (e) { id = ""; }
		out += id;
		var cls = "";
		try { cls = String(panel.GetAttributeString("class", "") || ""); } catch (e) { cls = ""; }
		cls = cls.replace(/\s+/g, " ").replace(/^ | $/g, "");
		if (cls) out += " ." + cls.split(" ").join(".");
		var isLabel = false;
		try { isLabel = String(panel.paneltype || "") === "Label"; } catch (e) { isLabel = false; }
		if (isLabel) {
			var text = "<notext>", raw = null;
			try { raw = panel.text; } catch (e) { raw = null; text = "<notext>"; }
			if (raw !== null) text = String(raw === undefined || raw === null ? "" : raw);
			text = text.replace(/\s+/g, " ");
			out += ' "' + (text.length > 60 ? text.slice(0, 60) + "…" : text) + '"';
		}
		return out;
	}

	// `depth` is how many levels BELOW this panel to descend (the panel itself is level 0), capped at DUMP_DEPTH; `budget`
	// is this dump's share of DUMP_MAX. Lines are built first and emitted in one pass, one say() each, so every line
	// carries this file's tag and `rg 'dump:'` finds them all.
	function dumpTree(panel, depth, budget, label) {
		if (!DUMP) return;
		try {
			var room = Math.min(budget, DUMP_MAX - dumpedLines) - 1;   // the root line is one of the budget's lines
			if (!ok(panel) || room <= 0) {
				say("dump: " + label + " skipped (" + (ok(panel) ? "the line budget is spent" : "no panel") + ")");
				return;
			}
			var cap = Math.min(depth, DUMP_DEPTH), lines = [dumpLine(panel, 0)], nodes = 0, deepest = 0;
			function walk(parent, level) {
				if (level >= cap) return;
				var count = 0;
				try { count = parent.GetChildCount(); } catch (e) { count = 0; }
				for (var i = 0; i < count && nodes < room; i++) {
					var child = null;
					try { child = parent.GetChild(i); } catch (e) { child = null; }
					if (!child) continue;
					lines.push(dumpLine(child, level + 1));
					nodes++;
					if (level + 1 > deepest) deepest = level + 1;
					walk(child, level + 1);
				}
			}
			walk(panel, 0);
			say("dump: " + label + " (" + nodes + " nodes, depth " + deepest + ")");
			for (var j = 0; j < lines.length; j++) {
				say("dump: " + lines[j]);
				dumpedLines++;
			}
		} catch (e) {
			say("dump: failed: " + e);
		}
	}

	// Which way the graphs pass went. One line, because "no band" has five reasons and they look identical from outside.
	function dumpExit(what) {
		if (!DUMP) return;
		say("dump: readGraphs exit: " + what);
	}

	// THE LINE THAT SETTLES IT. Called at the first column hover of the pass, whether the tooltip answers or not: if it is
	// there, its whole subtree is dumped (its rows, their ids, their text); if it is not, the graph's own children are
	// dumped instead and the id that was looked for is named, so "no tooltip" and "a tooltip in a shape we do not parse"
	// stop looking the same in the log.
	function dumpTooltip(graphs) {
		if (!DUMP) return;
		var tip = tooltip();
		if (ok(tip)) { dumpTree(tip, 6, 200, "tooltip " + TIP_ID); return; }
		say("dump: tooltip not found; looked for " + TIP_ID);
		dumpTree(ok(graphs) ? graphs : null, 1, 60, "graph root, one level");
	}

	// ============================ THE REPLAY URL, PROBED BY NAME ============================
	//
	// WHAT THIS IS FOR. Whether the client puts a replay's URL anywhere a panel can read it is the last cheap question about
	// the replay path, and Panorama cannot enumerate attributes — only `GetAttributeString(name, default)` and
	// `HasAttribute(name)` for a name you already know — so this is a fixed list of guesses, not a walk. A native click
	// handler that builds the URL and never stores it is the expected answer; this is what would prove otherwise.
	//
	// ALREADY KNOWN, so the next session does not re-derive it: the client logs no `dem.bz2` / `replay_salt` anywhere,
	// Panorama cannot read console.log anyway, and `upstream/` has only the stock layout and styles — so the URL's path is
	// compiled into pak01. In THIS pak's copy of the page the footer is `class="FooterBarBR"` holding
	// `<MatchDetailsReplayButton id="ReplayButton" />`: `ReplayButton` is an id and `FooterBarBR` is a CLASS, so the parent is
	// reached through the button, not by id. (The sibling board's notes call it an id; the layout says class.)
	var ATTRS = ["src", "texture", "image", "scaledImageTexture", "movie", "tooltip_text", "tooltiptext", "onactivate",
		"onmouseover", "defaultfocus", "acceptsfocus", "hittest", "style", "data-url", "data-replay", "url", "href",
		"replay", "replay_url", "match_id", "command", "action"];
	var DIALOG_VARS = ["replay", "url", "match_id"];

	function idOf(panel) {
		try { return String(panel.id === undefined || panel.id === null ? "" : panel.id); } catch (e) { return ""; }
	}
	function classOf(panel) {
		try { return String(panel.GetAttributeString("class", "") || ""); } catch (e) { return ""; }
	}
	function dotted(cls) { return String(cls || "").split(" ").join("."); }
	function typeOf(panel) {
		try { return String(panel.paneltype || "?"); } catch (e) { return "?"; }
	}

	// ONE LINE PER PANEL, and only when something answered. Every call has its own try: Panorama throws on a property a
	// panel type does not have, and one throw would take the rest of the probe with it.
	function attrProbe(panel, label) {
		if (!DUMP || !ok(panel)) return;
		var found = [], i, value = "";
		for (i = 0; i < ATTRS.length; i++) {
			value = "";
			try { value = String(panel.GetAttributeString(ATTRS[i], "") || ""); } catch (e) { value = ""; }
			if (value) found.push(ATTRS[i] + '="' + value.slice(0, 200) + '"');
		}
		// Not attributes, but a native panel can carry its state this way and each costs one guarded call.
		for (i = 0; i < DIALOG_VARS.length; i++) {
			value = "";
			try { value = String(panel.GetDialogVariable(DIALOG_VARS[i]) || ""); } catch (e) { value = ""; }
			if (value) found.push('dialog.' + DIALOG_VARS[i] + '="' + value.slice(0, 200) + '"');
		}
		// A Label's own text is a property, not an attribute, and it is what says "REPLAY EXPIRED".
		var isLabel = false;
		try { isLabel = String(panel.paneltype || "") === "Label"; } catch (e) { isLabel = false; }
		if (isLabel) {
			value = "";
			try { value = String(panel.text === undefined || panel.text === null ? "" : panel.text); } catch (e) { value = ""; }
			if (value) found.push('text="' + value.replace(/\s+/g, " ").slice(0, 200) + '"');
		}
		if (!found.length) return;
		say("dump: attrs " + label + " " + found.join(" "));
	}

	// ONCE PER PAGE SHOW, and not before the footer exists: the button is created with the page, so a first look that finds
	// neither the button nor its parent is a look too early, not an answer.
	function dumpReplay() {
		if (!DUMP || dumped.replay) return;
		try {
			var root = page();
			if (!ok(root)) return;
			var button = root.FindChildTraverse("ReplayButton");
			var bar = root.FindChildTraverse("FooterBarBR");
			if (!ok(button) && !ok(bar)) return;
			dumped.replay = true;

			if (ok(button)) {
				var parent = null;
				try { parent = button.GetParent ? button.GetParent() : null; } catch (e) { parent = null; }
				say("dump: replay button found: id \"" + idOf(button) + "\" class ." + dotted(classOf(button)) + ", parent " +
					(ok(parent) ? "id \"" + idOf(parent) + "\" class ." + dotted(classOf(parent)) : "none"));
				if (!ok(bar)) bar = parent;
			} else {
				say("dump: no #ReplayButton on this page; the footer was reached by id instead");
			}

			// EVERY PANEL OF THE PAGE WHOSE ID OR CLASS NAMES A REPLAY, so the log says what exists rather than what was
			// assumed: one summary line, then a probe of each, capped.
			var hits = [], visited = 0;
			function walk(panel, depth) {
				if (!ok(panel) || depth > 16 || visited > 4000 || hits.length > 40) return;
				visited++;
				var id = idOf(panel), cls = classOf(panel);
				if (/replay/i.test(id) || /replay/i.test(cls)) hits.push({ panel: panel, label: id || "(no id ." + dotted(cls) + ")" });
				var kids = [];
				try { kids = panel.Children ? panel.Children() : []; } catch (e) { kids = []; }
				for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
			}
			walk(root, 0);
			var names = [], h;
			for (h = 0; h < hits.length; h++) names.push(hits[h].label);
			say("dump: replay sweep: " + hits.length + " panel(s) with \"replay\" in their id or class (" + visited +
				" panels walked)" + (hits.length ? ": " + names.join(", ") : ""));

			// The page itself, for a dialog variable that carries the match or the url.
			attrProbe(root, "page CitadelPostGameNew");
			if (ok(button)) attrProbe(button, "ReplayButton");
			if (ok(bar)) attrProbe(bar, "ReplayButton's parent (" + (idOf(bar) || "no id") + " ." + dotted(classOf(bar)) + ")");
			// The parent's other children: a sibling label is where an expiry date or a url would sit.
			var siblings = [];
			try { siblings = ok(bar) && bar.Children ? bar.Children() : []; } catch (e) { siblings = []; }
			for (h = 0; h < siblings.length && h < 12; h++) {
				if (ok(button) && siblings[h] === button) continue;
				attrProbe(siblings[h], "sibling " + h + " (" + (idOf(siblings[h]) || "." + dotted(classOf(siblings[h]))) + ")");
			}
			// And everything the sweep found, skipping what has been probed already.
			for (h = 0; h < hits.length && h < 12; h++) {
				if (ok(button) && hits[h].panel === button) continue;
				if (hits[h].panel === bar) continue;
				attrProbe(hits[h].panel, hits[h].label);
			}
		} catch (e) {
			say("dump: replay probe failed: " + e);
		}
	}

	// ============================== THE TEAM VIEW: SwitchPage ==============================
	//
	// WHAT THE DEEP DUMP FOUND (2026-12-17 03:09, match 155644601): the graph root holds YLabels, XLabels, TypeDropDown,
	// SwitchPage, TeamCtnLeft, TeamCtnRight, RightPlayers, TeamScoreFriendly, TeamScoreEnemy and PlayerButton1…9 — and
	// `setSelected(type_0)` and `CitadelGraphShowAsTeam` both "accepted" (returned without throwing) while the tooltip stayed
	// the nine-row per-player souls-by-source shape. So "accepted" means only "did not throw", and the type dropdown is not
	// where the team view lives. `SwitchPage` is a panel nobody has pressed yet.
	//
	// THE ONLY EVIDENCE IS THE ROW COUNT. Two rows plus a clock is the team shape and the band read; anything else is not,
	// and nothing here treats a call's return value as proof of a change.
	function dumpSwitchPage(graphs) {
		if (!DUMP) return;
		try {
			var panel = ok(graphs) ? graphs.FindChildTraverse("SwitchPage") : null;
			if (!ok(panel)) {
				say("dump: no #SwitchPage under the graph root; the team view was not tried");
				return;
			}
			var kids = -1;
			try { kids = panel.GetChildCount(); } catch (e) { kids = -1; }
			say("dump: SwitchPage: id \"" + idOf(panel) + "\" class ." + dotted(classOf(panel)) + ", paneltype " + typeOf(panel) +
				", " + (kids < 0 ? "child count unreadable" : kids + " children"));
			// Its subtree at depth 3: a two-state control usually keeps the state — or the sibling it switches to — inside.
			dumpTree(panel, 3, 60, "SwitchPage");
			dumped.switchPage = true;
			dumped.pressed = pressSwitchPage(graphs, "the band needs the team view");
			if (dumped.pressed) say("dump: the tooltip's row count below is the evidence, not the acceptance above");
		} catch (e) {
			say("dump: SwitchPage probe failed: " + e);
		}
	}

	var hovered = null;
	var tipCache = null;
	// WHICH READER ANSWERED, AND WHY THE OTHER ONE COULD NOT. `tipUse` counts the columns each reader read in the pass
	// that is running, `tipFault` is the structural walk's reason for giving up, and `saidOnce` is what a pass has already
	// said — a per-column fault is ONE sentence in the log, not fourteen.
	var tipFault = "";
	var tipUse = { structure: 0, text: 0 };
	var saidOnce = {};
	var colourCache = null;      // the colour -> player map, and the match it was built for: built once, reused per column

	// "structure 12, the token parse 0", or "nothing" when neither answered — the phrase both passes end their line with.
	function readersWord() {
		var out = [];
		if (tipUse.structure) out.push("structure " + tipUse.structure);
		if (tipUse.text) out.push("the token parse " + tipUse.text);
		return out.length ? out.join(", ") : "nothing";
	}
	var graphFault = "";         // why the band pass gave up, if it did: "notooltip", "rows" or "pairing"
	var lastRows = -1;           // the last tooltip row count this pass actually saw: 2 means the team view
	var graphState = null;       // the graphs pass that is running, so a wake can cancel it; see wake()
	var graphDone = "";          // the match whose graphs were already read: one pass per match, not one per poll

	// The page is not the window root, and the graph tooltip is: it is a TooltipManager layer, not a child of this page.
	function windowRoot() {
		var panel = $.GetContextPanel();
		while (ok(panel) && ok(panel.GetParent ? panel.GetParent() : null)) panel = panel.GetParent();
		return ok(panel) ? panel : null;
	}

	// The shared board, when it is still the one this pass is working on. Every write below goes through this: a board that
	// has been replaced belongs to another match and must not be stamped with this one's read.
	function boardNow(match) {
		var board = null;
		try { board = $.PS2DBoard || null; } catch (e) { return null; }
		if (!board || String(board.id) !== String(match.id)) return null;
		return board;
	}

	// `MatchDetailsGraphs id="Graphs"`, inside the Graphs screen of the carousel. Present whether or not that screen is the
	// one on show — the carousel keeps all four and the sibling board reads these columns from the scoreboard screen.
	function graphRoot() {
		var panel = page();
		var graphs = ok(panel) ? panel.FindChildTraverse("Graphs") : null;
		return ok(graphs) ? graphs : null;
	}

	// The columns: the children of the canvas the engine draws the series into. Their count is the engine's, never a
	// constant here — this file must not care that a current client spaces 40 of them.
	function columns(graphs) {
		var canvas = ok(graphs) ? graphs.FindChildTraverse("Graph") : null;
		var kids = ok(canvas) && canvas.Children ? canvas.Children() : [];
		return kids || [];
	}

	function tooltip() {
		if (ok(tipCache)) return tipCache;
		var top = windowRoot();
		var tip = ok(top) ? top.FindChildTraverse(TIP_ID) : null;
		tipCache = ok(tip) ? tip : null;
		return tipCache;
	}

	// The tooltip's own labels in document order, whitespace collapsed: "27:51", "The Amber Hand", "171,451", "(50%)".
	function tipTokens() {
		var tip = tooltip();
		if (!ok(tip)) return [];
		var out = [];
		function walk(panel, depth) {
			if (!ok(panel) || depth > 16) return;
			try { if (panel.visible === false) return; } catch (e) { /* a panel with no visible flag is drawn */ }
			if (panel.paneltype === "Label") {
				var text = String(panel.text === undefined || panel.text === null ? "" : panel.text);
				text = text.replace(/\s+/g, " ").trim();
				if (text) out.push(text);
			}
			var kids = panel.Children ? panel.Children() : [];
			for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
		}
		walk(tip, 0);
		return out;
	}

	// "27:51 | The Amber Hand | 171,451 | (50%) | The Hidden King | 170,982 | (50%)" -> two rows.
	// THE FALLBACK, KEPT FOR A CLIENT WHOSE ROWS CARRY TEXT — and one that misaligns on this one: a row here has no name,
	// so (name, value, percent) triples turn a 12-row tooltip into 8 wrong ones (§46, log of 2026-12-17 15:26). `readTip`
	// asks the structural walk first and only comes here when it cannot answer; every row carries `hero` and `color` EMPTY
	// so both readers hand the callers one shape.
	// The stock tooltip is a clock, then (name, value, percent) per row, and one lone trailing number when the rows do not
	// add up to the total (which is how souls by source counts a player's souls). Anything else is not a tooltip this file
	// can read, and reads as no tooltip rather than as a partial one. `sig` is the freshness test: a hovered column must
	// produce a tooltip that differs from the one before it, or the read is the previous column's.
	function tipRows() {
		var tokens = tipTokens();
		if (tokens.length < 4) return null;
		// The clock leads the stock tooltip (the sibling board reads it that way, live). A tooltip that leads with a line of
		// its own — a heading — is accepted one token later rather than thrown away, because the first press on a real
		// client read no tooltip at all and this is the cheapest difference that could explain it; the clock is found by
		// its shape either way, and nothing else in the tooltip looks like a clock.
		var at = /^\d+:\d\d$/.test(tokens[0]) ? 0 : (/^\d+:\d\d$/.test(tokens[1]) ? 1 : -1);
		if (at < 0) return null;
		var rest = tokens.slice(at + 1), total = null;
		if (rest.length % 3 === 1) total = rest.pop();
		if (rest.length % 3 !== 0 || !rest.length) return null;
		var rows = [];
		for (var i = 0; i < rest.length; i += 3) {
			rows.push({ name: rest[i], value: num(rest[i + 1]), hero: 0, color: "", pct: null });
		}
		return { time: secs(tokens[at]), rows: rows, total: total === null ? null : num(total), sig: tokens.join("|") };
	}

	// "27:51" -> 1671, or -1 when it is not a clock.
	function secs(text) {
		var hit = /(\d+):(\d\d)/.exec(String(text === undefined || text === null ? "" : text).replace(/\s+/g, " "));
		return hit ? Number(hit[1]) * 60 + Number(hit[2]) : -1;
	}

	// A panel's own inline background-color, upper-cased: "" when it has none. `String(style.backgroundColor)` round-trips
	// on this engine — the sibling board keys its whole colour map on exactly this read — so a colour taken from a tooltip
	// row and a colour taken from a scoreboard swatch are comparable strings.
	function inlineColour(panel) {
		if (!ok(panel)) return "";
		try { return String(panel.style.backgroundColor || "").toUpperCase(); } catch (e) { return ""; }
	}

	// A player's colour where it is a swatch: the scoreboard row's `#PlayerColor`, or a graph player button's — the panel
	// `pg_board.js` builds its map from (live on clients 6861/6864).
	function swatchColour(panel) {
		return inlineColour(ok(panel) ? panel.FindChildTraverse("PlayerColor") : null);
	}

	// And where it is a bar: the tooltip row's `#ColorBar`.
	function barColour(panel) {
		return inlineColour(ok(panel) ? panel.FindChildTraverse(TIP_BAR) : null);
	}

	// The row's `#HeroImage` hero, 0 when it has none — which on this client it never has (§46: no heroid).
	function heroOf(panel) {
		var image = ok(panel) ? panel.FindChildTraverse(TIP_HERO) : null;
		if (!ok(image)) return 0;
		try { return Number(image.heroid) || 0; } catch (e) { return 0; }
	}

	// A tooltip row's own texts, whitespace collapsed: the value, the percent, and — on the graphs that name their rows — a
	// name. Order is the engine's: name first where there is one, then the number, then "(10%)".
	function textsOf(panel) {
		var out = [], kids = ok(panel) && panel.Children ? panel.Children() : [];
		for (var i = 0; i < kids.length; i++) {
			if (typeOf(kids[i]) !== "Label") continue;
			var text = "";
			try { text = String(kids[i].text === undefined || kids[i].text === null ? "" : kids[i].text); } catch (e) { text = ""; }
			text = text.replace(/\s+/g, " ").replace(/^ | $/g, "");
			if (text) out.push(text);
		}
		return out;
	}

	// ONE ROW: {name, hero, color, value, pct}, or null when the row says nothing this file can use.
	// The value is the LAST non-percent text and the percent is the text with a "%" in it, so the shape is decided by what
	// the texts are rather than by how many there are — which is what lets the same walk read a player row (two texts) and
	// a named row (three) without a class name to tell them apart.
	function tipRow(panel) {
		var texts = textsOf(panel), value = null, pct = null, name = "", i;
		for (i = 0; i < texts.length; i++) {
			if (texts[i].indexOf("%") >= 0) { pct = Math.abs(num(texts[i])); continue; }
			if (/^\d+:\d\d$/.test(texts[i])) continue;             // a clock inside a row is the column's time
			if (/^[-+]?[\d.,\s]+$/.test(texts[i])) value = num(texts[i]);
			else if (!name) name = texts[i];
		}
		// A value that arrives after the name (name, value, percent) leaves `value` as the last number, which is the one
		// wanted; a row that is a name and a percent only has no number, and is not a series row.
		if (value === null) return null;
		return { name: name, hero: heroOf(panel), color: barColour(panel), value: value, pct: pct === null ? 0 : pct };
	}

	// A CONTAINER IS A ROW WHEN IT IS MADE OF A BAR AND A HERO — the only mark this client gives a row (§46 dump: every
	// player row is `#ColorBar`, `#HeroImage`, value, percent, in that order, and the containers themselves carry no
	// class). A client that names its rows in text still has the bar and the hero, so this finds those rows too.
	function isRow(panel) {
		if (!ok(panel)) return false;
		var kids = panel.Children ? panel.Children() : [], bar = false, hero = false;
		for (var i = 0; i < kids.length; i++) {
			var id = idOf(kids[i]);
			if (id === TIP_BAR) bar = true;
			else if (id === TIP_HERO) hero = true;
		}
		return bar || hero;
	}

	// THE TOOLTIP, READ BY ITS STRUCTURE -> { time, rows, sig } or null, with `tipFault` saying why not.
	// The rows live under `Contents`; the clock row is the first child that holds one clock-shaped text. A row whose texts
	// do not resolve to a number is refused WHOLE rather than dropped — a sum with a player silently missing is a lead
	// that never happened — and the refusal is logged so the shape can be fixed rather than guessed at.
	function tipStructure() {
		var tip = tooltip();
		if (!ok(tip)) { tipFault = "there is no tooltip panel"; return null; }
		try { if (tip.visible === false) { tipFault = "the tooltip is not visible"; return null; } } catch (e) { /* drawn */ }
		var contents = tip.FindChildTraverse(TIP_CONTENTS);
		var root = ok(contents) ? contents : tip;
		var time = -1, rows = [], i;
		function walk(panel, depth) {
			if (!ok(panel) || depth > 8) return;
			try { if (panel.visible === false) return; } catch (e) { /* drawn */ }
			var kids = panel.Children ? panel.Children() : [];
			// the clock row: one child, and that child is a clock
			if (kids.length === 1 && typeOf(kids[0]) === "Label") {
				var only = textsOf(panel)[0] || "";
				if (secs(only) >= 0 && time < 0) { time = secs(only); return; }
			}
			if (isRow(panel)) {
				rows.push(tipRow(panel));
				return;
			}
			for (var k = 0; k < kids.length; k++) walk(kids[k], depth + 1);
		}
		walk(root, 0);
		if (time < 0) time = secs(tipTokens()[0] || "");
		if (time < 0) { tipFault = "no clock in the tooltip"; return null; }
		if (!rows.length) {
			tipFault = "no row built of a #" + TIP_BAR + " or a #" + TIP_HERO + " under " +
				(ok(contents) ? "#" + TIP_CONTENTS : "the tooltip");
			return null;
		}
		for (i = 0; i < rows.length; i++) {
			if (rows[i]) continue;
			tipFault = "a row whose texts resolve to no number (" + rows.length + " row(s) found, " +
				textsOf(root).join(" | ").slice(0, 120) + ")";
			return null;
		}
		var sig = String(time);
		for (i = 0; i < rows.length; i++) {
			sig += "|" + (rows[i].color || "-") + ":" + (rows[i].hero || 0) + ":" + rows[i].name + ":" + rows[i].value;
		}
		return { time: time, rows: rows, sig: sig };
	}

	// WHICH READER ANSWERS. Structure first — the row shapes this client actually draws — and the token parse only when the
	// walk cannot answer, because on this client the token parse is the one that misaligns. Both are counted per pass, so
	// the log can say which one a press used instead of this file assuming it.
	function readTip() {
		tipFault = "";
		var struct = tipStructure();
		if (struct) { tipUse.structure++; return struct; }
		var text = tipRows();
		if (text) { tipUse.text++; return text; }
		return null;
	}

	function hideTip() {
		var tip = tooltip();
		try { if (ok(tip) && tip.BHasClass(SHOWN_CLASS)) tip.RemoveClass(SHOWN_CLASS); } catch (e) { /* nothing to hide */ }
	}

	// The stock column's own handler, dispatched rather than simulated: the tooltip opens from C++, in this same frame.
	function hover(column) {
		if (!ok(column)) return false;
		try {
			$.DispatchEvent("DispatchPanelEvent", column, "onmouseover");
			hovered = column;
			return true;
		} catch (e) { return false; }
	}

	function unhover() {
		var column = hovered;
		hovered = null;
		if (ok(column)) { try { $.DispatchEvent("DispatchPanelEvent", column, "onmouseout"); } catch (e) { /* already gone */ } }
		hideTip();
	}

	function setType(graphs, id) {
		var dd = ok(graphs) ? graphs.FindChildTraverse("TypeDropDown") : null;
		if (!ok(dd)) return false;
		try { dd.SetSelected("type_" + id); return true; } catch (e) { return false; }
	}

	function asTeam(graphs, on) {
		try { $.DispatchEvent("CitadelGraphShowAsTeam", graphs, on ? 1 : 0); return true; } catch (e) { return false; }
	}

	// The graph type by its dropdown label. `AccessDropDownMenu` is the stock accessor the sibling board uses; when it or
	// the option ids are not there, the id seen live is the fallback and the read either works or voids its field.
	function typeId(graphs, spec) {
		var found = idForLabel(graphs, typeName(spec));
		return found < 0 ? spec[2] : found;
	}

	function labelText(panel) {
		if (!ok(panel)) return "";
		try { if (typeof panel.text === "string" && panel.text.trim()) return panel.text.trim(); } catch (e) { /* walk on */ }
		var kids = panel.Children ? panel.Children() : [];
		for (var i = 0; i < kids.length; i++) {
			var text = labelText(kids[i]);
			if (text) return text;
		}
		return "";
	}

	// The dropdown's current selection, so the pass can put it back. `GetSelected` is not an API this project has used
	// before — it is tried and its failure is reported, never assumed.
	function readType(graphs) {
		try {
			var dd = ok(graphs) ? graphs.FindChildTraverse("TypeDropDown") : null;
			var got = ok(dd) && dd.GetSelected ? String(dd.GetSelected()) : "";
			if (/^type_\d+$/.test(got)) return got;
		} catch (e) { /* the caller restores what it can */ }
		return "";
	}

	// (The old restoreType is gone: it read the dropdown with `GetSelected`, which answers nothing on this client, and then
	// fell back to setting the souls graph — which fought the restore and left the reader's graph changed. `restoreGraph`
	// reads the label the dropdown actually shows, and puts back that.)

	// One step at a time, a frame apart, because the tooltip fills on a later frame than the hover. A step that has not
	// answered after FRAME_TRIES frames ends its own list: an unanswered column is a column this file does not have.
	function runList(steps, state, onEnd) {
		var i = 0, tries = 0;
		function attempt() {
			if (state.cancelled) { onEnd(false); return; }
			var got = null;
			try { got = steps[i].check(tries); } catch (e) { got = null; }
			if (got !== null && got !== undefined && got !== false) {
				try { steps[i].take(got); } catch (e) { say("a graph step could not keep its read: " + e); }
				i++;
				tries = 0;
				if (i >= steps.length) { onEnd(true); return; }
				act();
				return;
			}
			tries++;
			if (tries > FRAME_TRIES) { onEnd(false); return; }
			$.Schedule(0, attempt);
		}
		function act() {
			try { steps[i].act(); } catch (e) { onEnd(false); return; }
			$.Schedule(0, attempt);
		}
		act();
	}

	// A TOGGLE PRESSED BLIND IS A COIN FLIP: the control that would take the graph into the team view would take it out of
	// it again. So the press is conditional on the row count the pass read BEFORE changing anything — two rows means the view
	// is already the one the band needs, and the screenshot's dropdown (General vs Player-Specific) is not a view at all.
	function needsViewSwitch(sawRows) { return sawRows !== 2; }

	// WHICH TEAM A TOOLTIP ROW NAMES. The board is the only place a name means a player, so the match's own rows are the
	// dictionary: a name that matches exactly one team's player is that team; a name that matches nobody, or players on both
	// sides (two people called the same thing), names no team — and a column containing one is voided rather than guessed.
	function teamOfName(match, name) {
		var key = String(name === undefined || name === null ? "" : name).replace(/\s+/g, " ").replace(/^ | $/g, "").toUpperCase();
		if (!key) return -1;
		var team = -1;
		for (var t = 0; t < 2; t++) {
			for (var s = 0; s < match.teams[t].rows.length; s++) {
				var who = String(match.teams[t].rows[s].personaname || "").replace(/\s+/g, " ").replace(/^ | $/g, "").toUpperCase();
				if (!who || who !== key) continue;
				if (team >= 0 && team !== t) return -1;   // the same name on both sides names nobody
				team = t;
			}
		}
		return team;
	}

	// THE COLUMN'S TWO TEAM TOTALS, FROM THE SHAPE THAT ARRIVED. One row per player — the shape this client actually draws —
	// adds up to exactly the same two numbers a two-row team tooltip states outright.
	function pairFromPlayers(tip, match) {
		if (!tip || !tip.rows || !tip.rows.length) return null;
		var sums = [0, 0], seen = {}, i;
		for (i = 0; i < tip.rows.length; i++) {
			var row = tip.rows[i], key = String(row.name || "").toUpperCase();
			if (!key || seen[key]) return null;          // no name, or the same name twice: nothing here is attributable
			seen[key] = 1;
			var team = teamOfName(match, row.name);
			if (team < 0) return null;                   // a name that is nobody: void this column, do not place it on a team
			sums[team] += row.value;
		}
		return sums;
	}

	// ================================ WHO A COLOUR IS ================================
	//
	// THE IDENTITY THAT REPLACES SUM-MATCHING. A tooltip row names nobody (§46), so the dictionary has to come from the
	// screen's own rows: every scoreboard row carries a `#PlayerColor` swatch whose inline background-color is the colour
	// the graph draws, and that row already knows which team it is on. Built ONCE per match (the rows cannot change under a
	// finished match) and reused for every column of every graph, so the twelve re-reads of the old passSources — and the
	// sum it tried to match them by — have nothing left to do.
	// A colour two players share names NEITHER: the entry is kept, marked `twin`, and any column that uses it is dropped
	// rather than placed on a team, which is the one thing this file must never do.
	function colourMapFor(match) {
		var total = match.teams[0].rows.length + match.teams[1].rows.length;
		if (colourCache && colourCache.id === String(match.id) && colourCache.total === total) return colourCache;
		var one = { id: String(match.id), by: {}, named: 0, total: 0, twins: 0, bare: 0, source: "the scoreboard's own rows" };
		for (var t = 0; t < 2; t++) {
			for (var s = 0; s < match.teams[t].rows.length; s++) {
				var row = match.teams[t].rows[s], colour = String(row.colour || "");
				one.total++;
				if (!colour) { one.bare++; continue; }
				var had = one.by[colour];
				if (had) {
					if (!had.twin) one.twins++;
					had.twin = true;
					had.slot = -1;
					continue;
				}
				one.by[colour] = { slot: t * 6 + s, team: t, name: String(row.personaname || ""), twin: false };
				one.named++;
			}
		}
		colourCache = one;
		return one;
	}

	// ONE ROW, PLACED BY ITS COLOUR: {slot, team, name, how} or null. The colour in the row itself is the identity; a
	// tooltip that carries one colour for all its rows is the next place it can be; and the button that was pressed for a
	// per-player graph is the last — `pg_board.js` names players by that button's swatch, live on 6861/6864.
	function playerOf(tip, button, map) {
		var seen = {}, who = null, i;
		if (tip && tip.rows) {
			for (i = 0; i < tip.rows.length; i++) {
				var colour = tip.rows[i].color;
				if (!colour || seen[colour]) continue;
				seen[colour] = 1;
				var found = map.by[colour];
				if (!found || found.twin) return null;                 // a colour nobody has, or two players on one: nobody
				if (who && who.slot !== found.slot) return null;       // two players' colours in one column: not one player's graph
				who = found;
			}
		}
		if (who) return { slot: who.slot, team: who.team, name: who.name, how: "the row's #" + TIP_BAR };
		var onTip = map.by[barColour(tip)];
		if (onTip && !onTip.twin) return { slot: onTip.slot, team: onTip.team, name: onTip.name, how: "the tooltip's #" + TIP_BAR };
		var onButton = map.by[swatchColour(button)];
		if (onButton && !onButton.twin) {
			return { slot: onButton.slot, team: onButton.team, name: onButton.name, how: "the pressed player button's #PlayerColor" };
		}
		return null;
	}

	// A COLUMN SUMMED THROUGH WHO ITS ROWS ARE: [team0, team1] or null. Every row must be a player the map names, and no
	// player may appear twice — a column that cannot be read that way is dropped, never guessed at.
	function sumByColour(tip, map) {
		var sums = [0, 0], seen = {}, i;
		for (i = 0; i < tip.rows.length; i++) {
			var who = map.by[tip.rows[i].color];
			if (!who || who.twin || seen[who.slot]) return null;
			seen[who.slot] = 1;
			sums[who.team] += tip.rows[i].value;
		}
		return sums;
	}

	// A COLUMN, AND WHICH SHAPE IT WAS: {pair, how, why, text}. `pair` null means the column is dropped and `why`/`text`
	// say so in one sentence:
	//   "colours" — every row carries a colour the scoreboard named: the value goes to that player's own team;
	//   "pair"    — two rows and nothing to name them by: paired against the team totals, as the team view always was;
	//   "names"   — the rows carry text names: the board's own names decide the team (kept for a client that names rows).
	// `checkTotals` is the last column only, where the scoreboard knows the answer: the graph is this match's souls graph
	// when the sums are the two totals within the same tolerance a team tooltip is allowed — otherwise the lead would be
	// invented from the wrong graph.
	function columnTotals(tip, map, match, totals, checkTotals) {
		function no(why, text) { return { pair: null, how: "", why: why, text: text }; }
		if (!tip || !tip.rows || !tip.rows.length) return no("empty", "no rows");
		var withColour = 0, i;
		for (i = 0; i < tip.rows.length; i++) if (tip.rows[i].color) withColour++;
		if (withColour && withColour < tip.rows.length) {
			return no("shape", "only " + withColour + " of " + tip.rows.length + " rows carry a colour, so the rows are half named");
		}
		var sums = null, how = "";
		/* NO COLOUR MAP IS NOT A BROKEN COLUMN — IT IS A CLIENT THAT DOES NOT NAME ITS ROWS. Measured on the live client
		   2026-12-17 17:15: the scoreboard's rows are bare ("12 of 12 rows bare"), so no tooltip row can be named by
		   colour, and this function used to DROP every column and say the text parse would answer — while never reaching
		   the routes that need no identity at all. A two-row tooltip in the team view carries the team NAMES and the two
		   totals (`…|#BF9A53FF:0:Hidden King:219209|#5B79E6FF:0:Archmother:185252`), which is a band without knowing who
		   anyone is. So a missing map falls through to the pair and name routes instead of returning here. */
		if (withColour && map.named) {
			sums = sumByColour(tip, map);
			if (!sums) return no("colour", "a colour on a row that names nobody on the scoreboard, or one player twice in a column");
			how = "colours";
		} else {
			var pair = pairOf(tip, totals);
			if (pair) { sums = pair; how = "pair"; }
			else {
				sums = pairFromPlayers(tip, match);
				if (!sums) return no("names", tip.rows.length + " row(s) that neither pair with nor add up to the team totals");
				how = "names";
			}
		}
		if (checkTotals) {
			var tolerance = Math.max(50, TEAM_TOLERANCE * (totals[0] + totals[1]));
			if (Math.abs(sums[0] - totals[0]) + Math.abs(sums[1] - totals[1]) > tolerance) {
				return no("totals", "sums to " + sums[0] + " / " + sums[1] + " against the " + totals[0] + " / " + totals[1] +
					" the scoreboard's totals rows give");
			}
		}
		return { pair: sums, how: how, why: "", text: "" };
	}

	// Which tooltip row is team 0. The graph's own last column equals the scoreboard's totals rows to within a soul or two,
	// so the closer of the two pairings names the rows; a pairing that fits neither, or that fits both equally, names
	// nothing and the band is dropped rather than signed with a coin toss.
	function pairOf(tip, totals) {
		if (!tip || !tip.rows || tip.rows.length !== 2) return null;
		var a = tip.rows[0], b = tip.rows[1];
		if (a.name === b.name) return null;
		var keep = Math.abs(a.value - totals[0]) + Math.abs(b.value - totals[1]);
		var swap = Math.abs(a.value - totals[1]) + Math.abs(b.value - totals[0]);
		var tolerance = Math.max(50, TEAM_TOLERANCE * (totals[0] + totals[1]));
		if (Math.min(keep, swap) > tolerance) return null;
		if (keep === swap) return null;
		return keep < swap ? [a.value, b.value] : [b.value, a.value];
	}

	// The band: the souls graph in team mode, read at the last column first (that is the read the totals can be checked
	// against) and then column by column left to right, so the field comes out in column order.
	// EVERY COLUMN IS ONE TOOLTIP, and every row in it is a player named by COLOUR (§46). The two team numbers of a column
	// are those players' values added up through the scoreboard's own team assignment — never a row count assumed, never a
	// pair of rows guessed. A column with a colour that names nobody is dropped, and the pass says which and why once.
	function passBand(match, state, onDone) {
		var graphs = graphRoot(), cols = columns(graphs);
		if (!ok(graphs) || cols.length < 2) { onDone(null); return; }
		var totals = [match.teams[0].totals.stats.souls, match.teams[1].totals.stats.souls];
		var last = cols.length - 1, prev = "", pairs = [], final = null, sawRows = -1;
		/* THE CLOCK IS WHAT CHANGES PER COLUMN, NOT THE VALUES. Measured 2026-12-17 17:20: forty columns took ten
		   seconds, and `runList` allows eight frame attempts a step — so the columns that cost the full wait are the ones
		   whose numbers are IDENTICAL to the previous column's, which on a flat stretch of the curve is most of them: the
		   whole signature repeats, the step keeps saying "not yet", and it burns every attempt before accepting the read
		   it already had. The tooltip's clock (`52:44`) is different at every column, so that is the change worth
		   waiting for; the values are allowed to repeat because the match's are. */
		var prevTime = -1;
		graphFault = "";
		lastRows = -1;
		saidOnce = {};
		tipUse = { structure: 0, text: 0 };
		var map = colourMapFor(match);
		// WHAT THE PASS READ, for the one line it ends with: how many columns it kept, the spread of rows a column gave, and
		// a count per reason for the ones it dropped. The reasons are counted, not repeated: forty columns of the same fault
		// is one sentence and a number.
		var seen = { kept: 0, few: 0, many: 0, how: { colours: 0, pair: 0, names: 0 } };
		var dropped = {};
		function tally(bag, key) { bag[key] = (bag[key] || 0) + 1; }
		function reasons() {
			var out = "", key;
			for (key in dropped) {
				if (!dropped.hasOwnProperty(key)) continue;
				out += (out ? ", " : "") + key + " on " + dropped[key] + " column(s)";
			}
			return out;
		}
		if (!map.named) {
			once("band:colour", "band: the scoreboard's rows carry no readable #PlayerColor on this client (" + map.bare + " of " +
				map.total + " rows bare), so a tooltip row cannot be named by colour: the text parse answers, as it did before");
		}

		function step(index) {
			var column = cols[index < 0 ? last : index];
			var where = index < 0 ? "the last column" : "column " + index;
			return {
				act: function () { hover(column); },
				check: function (tries) {
					// DUMP 2: at the first column of the pass, and one frame after its hover, whether the tooltip answered.
					if (DUMP && !dumped.tooltip && tries === 0 && index < 0) {
						dumped.tooltip = true;
						dumpTooltip(graphs);
					}
					var tip = readTip(), giving = tries >= FRAME_TRIES;
					// DUMP 2b: the row count after the SwitchPage press, which is the only evidence that anything changed.
					if (DUMP && dumped.switchPage && dumped.pressed && !dumped.switchRows && (tip || giving)) {
						dumped.switchRows = true;
						lastRows = tip ? tip.rows.length : -1;
						if (tip && viewState.now !== null) viewState.now = tip.rows.length === 2;   // what the press did, if anything
						say("dump: " + (dumped.pressed ? "after the SwitchPage press" : "after the SwitchPage attempt (the press threw)") + ": " +
							(tip ? tip.rows.length + " row(s) (" + tip.sig.slice(0, 160) + ")" +
							(tip.rows.length === 2 ? " — the team shape" : " — not the team shape") : "no parsable tooltip"));
					}
					// An empty or unparsable tooltip and a tooltip whose rows name nobody are different faults, and both are
					// said out loud once, because that sentence is how the next session knows which one it is.
					if (!tip || !tip.rows.length) {
						if (giving) {
							graphFault = "notooltip";
							once("band:notooltip", "band: " + where + " gave no parsable tooltip (" +
								(tipFault ? "the structural walk: " + tipFault + "; " : "") +
								tipTokens().join(" | ").slice(0, 200) + ")");
						}
						return null;
					}
					if (tip.time === prevTime && tries < FRAME_TRIES) return null;
					// WHATEVER SHAPE IT HAS, NAMED BEFORE IT IS SUMMED. A row is placed by its colour first; a tooltip whose
					// rows carry names is placed by those; two rows and nothing to name them by are paired against the
					// totals, as the team view always was. A row that names nobody drops the column — never a guess.
					var got = columnTotals(tip, map, match, totals, index < 0);
					if (!got.pair) {
						if (giving) {
							graphFault = got.why === "totals" ? "pairing" : got.why;
							// "totals" is not a dropped column: it is the identification failing, i.e. this is not the souls
							// graph, so it is counted as such and not as a column with something wrong with it.
							if (got.why !== "totals") tally(dropped, got.why);
							once("band:" + got.why, "band: " + where + " dropped: " + got.text + " (" + tip.sig.slice(0, 200) + ")");
						}
						return null;
					}
					return { sig: tip.sig, pair: got.pair, rows: tip.rows.length, how: got.how };
				},
				take: function (got) {
					prev = got.sig;
					if (tip.time !== undefined && tip.time >= 0) prevTime = tip.time;
					seen.kept++;
					seen.how[got.how] = (seen.how[got.how] || 0) + 1;
					if (!seen.few || got.rows < seen.few) seen.few = got.rows;
					if (got.rows > seen.many) seen.many = got.rows;
					if (index < 0) {
						final = got.pair;
						// THE IDENTIFICATION, ON THE EVIDENCE. The dropdown's own answer is a convenience that does not even
						// arrive on this client; what makes this the souls graph is that its last column is this match's two
						// team totals, to within a soul or two — stated in two rows in the team view, or added up from one row
						// per player through the colours the scoreboard gave them. Said out loud either way, with the shape.
						say("the souls graph is showing: " + where + " " +
							(got.how === "colours" ? "adds up from " + got.rows + " player rows by their colours to"
								: got.how === "pair" ? "pairs with" : "adds up from " + got.rows + " named rows to") +
							" the team totals (" + final[0] + " / " + final[1] + " against " + totals[0] + " / " + totals[1] + ")");
					} else pairs[index] = got.pair;
				}
			};
		}

		/* 0. WHAT THE GRAPH SHOWS NOW, before anything is touched. The row count at the last column is the only readable
		   state, and it decides whether a view switch is needed at all. */
		var probe = {
			act: function () { hover(cols[last]); },
			check: function (tries) {
				var tip = readTip();
				if (!tip) {
					if (tries >= FRAME_TRIES) {
						graphFault = "notooltip";
						once("band:notooltip", "band: the last column gave no parsable tooltip before any switch (" +
							(tipFault ? "the structural walk: " + tipFault + "; " : "") +
							tipTokens().join(" | ").slice(0, 200) + ")");
					}
					return null;
				}
				if (tip.time === prevTime && tries < FRAME_TRIES) return null;
				return tip;
			},
			take: function (tip) {
				prev = tip.sig;
				if (tip.time !== undefined && tip.time >= 0) prevTime = tip.time;
				sawRows = tip.rows.length;
				lastRows = tip.rows.length;
				// The first row count of the pass is the reader's own view, and it is what the restore goes back to.
				if (viewState.saved === null) {
					viewState.saved = tip.rows.length === 2;
					viewState.now = viewState.saved;
				}
				if (DUMP) {
					say("dump: the graph shows " + tip.rows.length + " row(s) before any switch (" +
						(tip.rows.length === 2 ? "the team shape" : "not the team shape") + ")");
				}
			}
		};
		/* 1. THE VIEW BEFORE THE TYPE, and only when that row count asks for it. `SwitchPage` is the one control the deep
		   dump found that is not a container, a label or a player button, and it goes first because a General type read in
		   player view is a wall of rows nobody can pair. */
		var view = {
			act: function () {
				if (!needsViewSwitch(sawRows)) {
					if (DUMP) say("dump: view: already the team shape; not pressed");
					return;
				}
				if (DUMP && !dumped.switchPage) {
					// The description and the subtree are worth one look on the first press; after that the press and the
					// row count are the evidence.
					dumped.switchPage = true;
					dumpSwitchPage(graphs);
					return;
				}
				changeView(graphs, true, "the band needs the team view");
			},
			check: function () { return true; },
			take: function () {}
		};
		/* 2. THE TYPE: "Souls Collected", the first item of the General group the screenshot shows. `typeId` asks the
		   dropdown's own menu for that label first, and the id seen live (0) is only the fallback — and the line below
		   records what the dropdown says it is showing afterwards, because a call returning is not a graph changing. */
		var kind = {
			act: function () {
				chooseType(graphs, TYPE_SOULS);      // writes only when the label differs, and records that it wrote
				asTeam(graphs, true);                // a convenience; the row count is the evidence
				if (DUMP) say("dump: the dropdown now shows \"" + currentKind(graphs) +
					"\" — \"Souls Collected\" is what the band needs");
			},
			check: function () { return true; },
			take: function () {}
		};
		var steps = [probe, view, kind];
		steps.push(step(-1));
		for (var c = 0; c < last; c++) steps.push(step(c));
		runList(steps, state, function (allRead) {
			// ONE LINE, ON EVERY WAY OUT: the shape that answered, the rows a column actually gave, and what was kept
			// against what was dropped and why. This is the sentence a press is diagnosed from, so it is said by the pass
			// that knows, not reconstructed afterwards from a band's length.
			var why = reasons(), by = readersWord();
			say("band: " + seen.kept + " of " + cols.length + " column(s) kept" +
				(seen.kept ? ", " + (seen.few === seen.many ? seen.few : seen.few + "–" + seen.many) + " row(s) a column, summed by " +
					(seen.how.colours ? "colour" : seen.how.pair ? "the pair" : "name") : "") +
				(why ? "; dropped " + why : "") +
				"; read by " + by +
				", colours " + map.named + " of " + map.total + " players named" + (map.twins ? " (" + map.twins + " shared)" : ""));
			if (!allRead || !final) { onDone(null, graphFault); return; }
			var band = [];
			for (var i = 0; i < last; i++) {
				if (!pairs[i]) { onDone(null, graphFault || "pairing"); return; }   // a gap voids the field: a shifted band is a wrong lead
				band.push(pairs[i][0] - pairs[i][1]);
			}
			band.push(final[0] - final[1]);
			onDone(band, "");
		});
	}

	// The souls by source: the same graph on its per-player setting, at the last column, one pick per player. The panel's
	// buckets are read in the order it gives them, and their number is the panel's business — a recorded client gave seven
	// to nine per player, so this never assumes the five the URL format's shape happens to show.
	// THE PRESS, IN THE THREE FORMS THE ENGINE MIGHT TAKE. The live log of 03:17 is unambiguous: `DispatchEvent("Activated",
	// panel, "")` throws "Event arguments could not be parsed", so the argument list is what the engine refuses, not the
	// event name. Each form gets its own try and the first that does not throw wins — and which one it was is logged, so the
	// next session does not have to rediscover it. Whether the graph then changed is still only ever the row count.
	function pressSwitchPage(graphs, why) {
		var panel = ok(graphs) ? graphs.FindChildTraverse("SwitchPage") : null;
		if (!ok(panel)) { if (DUMP) say("dump: SwitchPage press: no #SwitchPage to press (" + why + ")"); return false; }
		var forms = [
			["Activated(panel)", function () { $.DispatchEvent("Activated", panel); }],
			["SetFocus()", function () {
				if (typeof panel.SetFocus !== "function") throw new Error("no SetFocus on this panel");
				panel.SetFocus();
			}],
			["Activate(panel)", function () { $.DispatchEvent("Activate", panel); }]
		];
		for (var i = 0; i < forms.length; i++) {
			try {
				forms[i][1]();
			} catch (e) {
				if (DUMP) say("dump: SwitchPage press: " + forms[i][0] + " threw: " + e);
				continue;
			}
			if (DUMP) say("dump: SwitchPage press: " + forms[i][0] + " accepted — " + why);
			return true;
		}
		if (DUMP) say("dump: SwitchPage press: all forms threw — " + why);
		return false;
	}

	function passSources(match, state, onDone) {
		var graphs = graphRoot(), cols = columns(graphs);
		if (!ok(graphs) || !cols.length) { onDone(null); return; }
		var last = cols.length - 1;
		// WHOSE BUCKETS THESE ARE, BY COLOUR — the sum-matching is gone. A button's graph is one player's, and the player is
		// the colour on the tooltip's rows, or on the tooltip, or on the button that was pressed; the scoreboard's own
		// swatches name that colour (colourMapFor). Nothing here adds twelve tooltips up and hopes one total is a player's.
		saidOnce = {};
		tipUse = { structure: 0, text: 0 };
		var map = colourMapFor(match);
		var buttons = match.teams[0].rows.length + match.teams[1].rows.length;
		if (buttons > 12) buttons = 12;
		var got = {}, prev = "", asked = 0, kept = 0, byHow = {}, dropped = {};
		function tally(bag, key) { bag[key] = (bag[key] || 0) + 1; }
		if (!map.named) {
			once("sources:colour", "sources: the scoreboard's rows carry no readable #PlayerColor on this client (" + map.bare +
				" of " + map.total + " rows bare), so a tooltip names no player: the souls by source are dropped");
		}

		function step(n) {
			return {
				act: function () {
					try { $.DispatchEvent("CitadelMatchDetailsGraphClickPlayer", graphs, n); } catch (e) { /* the read fails next */ }
					hover(cols[last]);
				},
				check: function (tries) {
					var tip = readTip();
					// A TOOLTIP THAT DID NOT CHANGE IS NOT THIS BUTTON'S. Left unanswered it is reported, not read: the
					// previous player's buckets under this player's name is exactly the mistake colour identity exists to stop.
					if (!tip || !tip.rows.length) return tries < FRAME_TRIES ? null : { stale: true, text: "no parsable tooltip" };
					if (tip.sig === prev) {
						return tries < FRAME_TRIES ? null : { stale: true, text: "the tooltip did not change after the pick" };
					}
					return tip;
				},
				take: function (tip) {
					if (tip.stale) {
						asked++;
						tally(dropped, tip.text);
						once("sources:stale", "sources: button " + n + " " + tip.text + "; that read is dropped");
						return;
					}
					prev = tip.sig;
					asked++;
					var who = playerOf(tip, graphs.FindChildTraverse("PlayerButton" + n), map);
					if (!who) {
						tally(dropped, "a tooltip whose colour names nobody");
						once("sources:who", "sources: button " + n + "'s tooltip names its player by no colour the scoreboard has; " +
							"that read is dropped (" + tip.sig.slice(0, 160) + ")");
						return;
					}
					var rows = [];
					for (var i = 0; i < tip.rows.length; i++) {
						// NAME AND NUMBER, kept together: the bucket names are not the same set for every player — Urn, Trophy
						// Collector and Cultist Sacrifice appear only for the hero who has them — so the numbers alone could
						// never be labelled afterwards. A row that names no bucket cannot be labelled at all.
						if (!tip.rows[i].name) {
							tally(dropped, "a bucket row with no name");
							once("sources:name", "sources: button " + n + " has a bucket row with no name on it, so nothing can " +
								"label it; that read is dropped (" + tip.sig.slice(0, 160) + ")");
							return;
						}
						rows.push({ name: String(tip.rows[i].name), value: tip.rows[i].value });
					}
					got[who.slot] = rows;
					kept++;
					tally(byHow, who.how);
				}
			};
		}

		var steps = [{
			act: function () {
				chooseType(graphs, TYPE_SOURCES);
				asTeam(graphs, false);
				// THE SOURCES NEED THE PLAYER VIEW, and the same rule gets them there: press only when the view we believe is
				// showing is not the one this step wants. When the reader had the player view anyway, this press is also the
				// restore, and `restoreGraph` then finds nothing left to put back.
				changeView(graphs, false, "the souls by source need the player view");
			},
			check: function () { return true; },
			take: function () {}
		}];
		for (var n = 1; n <= buttons; n++) steps.push(step(n));
		runList(steps, state, function () {
			// ONE LINE, like the band's: how many players were named, by which colour, and why the rest were not.
			var how = "", key;
			for (key in byHow) if (byHow.hasOwnProperty(key)) how += (how ? ", " : "") + key + " on " + byHow[key];
			var why = "";
			for (key in dropped) if (dropped.hasOwnProperty(key)) why += (why ? ", " : "") + key + " on " + dropped[key];
			say("sources: " + kept + " of " + asked + " player(s) kept" + (how ? ", named by " + how : "") +
				(why ? "; dropped " + why : "") + "; read by " + readersWord());
			var out = [], slot;
			for (slot = 0; slot < 12; slot++) if (got[slot]) out.push({ slot: slot, buckets: got[slot] });
			onDone(out.length ? out : null);
		});
	}

	// THE PASS ITSELF, once per match and only after the board is in hand. What it finds goes onto the board object the URL
	// builder already reads, so there is no second channel and no second message: `$.PS2DBoard.band` and
	// `$.PS2DBoard.sources` are filled in when the graphs answer, and a press before that carries neither.
	function readGraphs(match) {
		if (!match || graphDone === String(match.id)) return;
		graphDone = String(match.id);
		// A FRESH SLATE BEFORE ANYTHING ELSE, so the restore is a no-op on the ways out that change nothing — otherwise an
		// early "no graphs root" would try to put back the label the PREVIOUS match recorded.
		kindState = { saved: "", now: "", changed: false };
		viewState = { saved: null, now: null, changed: false };
		var matchPage = page(), graphs = graphRoot(), cols = ok(graphs) ? columns(graphs) : [], state = { cancelled: false };
		if (DUMP) say("dump: readGraphs entered for match " + match.id);
		// THE PASS IS OVER, WHATEVER IT FOUND. `graphsAt` is stamped on every way out — including the two that read nothing —
		// because the host waits on it to know whether a re-open could carry a band yet. Without it, a page whose graph can
		// never be read would be told "not yet" forever, and the board it asked for would never be delivered.
		function over() {
			var done = boardNow(match);
			if (done) done.graphsAt = Date.now();
			restoreGraph(graphs);   // nothing has been changed on these ways out, and this is a no-op if so
		}
		if (!ok(matchPage)) { say("no post-game page to read: no band, no souls by source"); dumpExit("no page"); over(); return; }
		if (!ok(graphs)) { say("no #Graphs on this page: no band, no souls by source"); dumpExit("no graphs root"); over(); return; }
		if (cols.length < 2) {
			say("the graphs have no columns yet: no band, no souls by source");
			dumpExit("fewer than two columns (" + cols.length + ")");
			over();
			return;
		}
		graphState = state;   // from here a wake can cancel this pass; the two ways out above own nothing to cancel
		// WHAT THE READER HAD, READ BEFORE ANYTHING IS TOUCHED. The label is what the dropdown shows (the only readable form
		// on this client); the view is filled by the pass's first tooltip, because 2 rows is the team view.
		kindState.saved = currentKind(graphs);
		// DUMP 1: the graph root, five levels deep, and the canvas under it if that is a different panel. The 2026-12-17
		// 02:54 dump showed `Graphs (3 nodes, depth 2)` — a root with two unnamed children and nothing readable at depth 2 —
		// which cannot be where the columns and the type control live, and a shallower dump cannot say where they do.
		if (DUMP && !dumped.root) {
			dumped.root = true;
			dumpTree(graphs, 5, 120, "graph root");
			var canvas = ok(graphs) ? graphs.FindChildTraverse("Graph") : null;
			if (ok(canvas) && canvas !== graphs) {
				dumped.canvas = true;
				dumpTree(canvas, 5, 120, "graph canvas #Graph");
			} else {
				say("dump: no #Graph under the graph root; the columns are looked for in the root's own subtree");
			}
		}
		var saved = readType(graphs);
		say("reading the graphs: " + cols.length + " columns for the band, then the souls by source (" +
			(saved ? "the dropdown says " + saved : "the dropdown does not name the graph on this client: it is identified by its own last column") + ")");
		function finish(band, sources) {
			// ONE RULE FOR THE WHOLE PASS, on every way out — a read, a failure, a wake cancelling us: the graph goes back to
			// what the reader had, and only what this pass changed is changed back.
			unhover();
			restoreGraph(graphs);
			// A wake owns the graphs now: the pass stops here, and says so, because "no band" has this as one of its reasons.
			if (state.cancelled) {
				if (graphState === state) graphState = null;
				dumpExit("cancelled by a wake");
				return;
			}
			if (graphState === state) graphState = null;
			var board = boardNow(match);
			if (!board) {
				say("the board was replaced while the graphs were read: band and sources dropped");
				return;
			}
			board.band = band || [];
			board.sources = sources || [];
			/* WHEN, SO THE HOST CAN ANSWER A PAGE THAT WAS GIVEN ITS URL TOO EARLY. A panel's URL is built once, so a band
			   that finishes after that cannot be in it. The page asks for what it is missing by title — `2DPS:WANT:BAND` or
			   `2DPS:WANT:BOARD`, read by `2d_poststats.js` — and the host watches these clocks: a timestamp means "the read
			   is done and it produced something", `0` means "nothing to send". `graphsAt` is the odd one out: it is written
			   on every way out of the pass, so the host can tell "still reading" from "read nothing" and stop waiting for a
			   band that is never coming. None of them is in the payload — the page never needs a clock, only the board.
			   `bandAt`/`sourcesAt` are written at the end of the whole pass because the re-open is built from the board as
			   it stands: a band published a second early would have cost the souls by source, which finish right after. */
			var now = Date.now();
			board.bandAt = band ? now : 0;
			board.sourcesAt = sources ? now : 0;
			board.graphsAt = now;
			say("graphs read: band " + (band ? band.length + " columns" : "unread") +
				", souls by source " + (sources ? sources.length + " players" : "unread"));
			if (band && sources) {
				dumpExit("finished with band " + band.length + " columns and souls by source " + sources.length + " players");
			} else {
				dumpExit("finished with fault " + (graphFault || "none") + " (band " +
					(band ? band.length + " columns" : "unread") + ", souls by source " +
					(sources ? sources.length + " players" : "unread") + ")");
			}
		}

		passBand(match, state, function (band, fault) {
			if (state.cancelled) { if (graphState === state) graphState = null; return; }
			// No tooltip at all is not a band-shaped fault: every column will answer the same way, so the twelve picks the
			// souls by source would make are a second and a half of hovers that cannot work. Failed *pairings* still go on
			// to the sources, because a graph that will not name its two teams can still give one player's buckets.
			if (!band && fault === "notooltip") {
				say("the souls by source are skipped too: the graph tooltip could not be read at all");
				finish(null, null);
				return;
			}
			passSources(match, state, function (sources) { finish(band, sources); });
		});
	}

	// The key a board is sent under: the match and the roster, because a board is a fact about this match as this screen
	// drew it. A new match is a new id, so a new key — which is why re-arming cannot re-send the last one.
	function boardKey(match) {
		return match.id + ":" + match.teams[0].rows.length + "/" + match.teams[1].rows.length;
	}

	function boardId() {
		var board = null;
		try { board = $.PS2DBoard || null; } catch (e) { return ""; }
		return board && board.id ? String(board.id) : "";
	}

	// ================================ WAKING FOR THE NEXT MATCH ================================
	//
	// THE BUG THIS EXISTS FOR, from the second real session (2026-12-17). The post-game page is RE-USED between matches and
	// Panorama does not re-execute this script for the next one, so the arm at the bottom of this file runs once per
	// session. The log shows it exactly: the layout loaded at 00:59:25 and the reader worked for match 155574694; the next
	// match ended at 01:38:51 and was pressed at 01:39:18, and THIS FILE PRINTED NOTHING AT ALL — not even its start line
	// — so that press carried `g 0 chars` and the page fell through to the box for a board the screen had every number
	// for. Nothing else in this file could fix that: a reader that never runs cannot be asked for anything.
	//
	// THE SHAPE IS pak11's (mods/detailed-postgame: `CitadelMatchDetailsUpdated`, a `CitadelPostGameSelectScreenIndex`
	// page event, and one look a second at `PageVisible`), and its reason is in that board's notes: reopening a match that
	// is already loaded raises NO event, so a visibility look is not a fallback for the events — on that path it is the
	// only thing that works. Neither is allowed to be a precondition for the other.
	function pageVisible() {
		var panel = page();
		if (!ok(panel)) return false;
		try { return !!panel.BHasClass("PageVisible"); } catch (e) { return false; }
	}

	// One wake at a time: any chain already looking is cancelled first, because two chains would double every read and
	// the graphs and the tooltip are single-surface — two readers would fight over the same hover.
	function wake(cause, id) {
		var text = String(id === undefined || id === null ? "" : id);
		if (/^[1-9]\d{5,19}$/.test(text)) named = text;
		lastWake = Date.now();
		// A page show: the dumps are due again, and the 400-line cap is this show's, not the session's. A session cap would
		// silence the diagnostic after two shows — which is the opposite of "a handful of times" — so each show gets its
		// own room; delete `dumpedLines = 0` if a hard session cap is wanted instead.
		dumped = { root: false, tooltip: false, canvas: false, switch: false, replay: false, switchPage: false, switchRows: false, pressed: false };
		dumpedLines = 0;
		if (watchTimer) { $.CancelScheduled(watchTimer); watchTimer = null; }
		// THE GRAPHS ARE ONE SURFACE. A wake can land in the middle of a pass — the previous match's columns are being
		// hovered while the engine says the next match is up — and two passes stepping at once would fight over the same
		// tooltip, each reading the other's column. The old pass is cancelled and its hover released; the new match starts
		// its own, which it has to anyway because a pass is per match.
		if (graphState) {
			graphState.cancelled = true;
			graphState = null;
			unhover();
		}
		say("waking for match " + (named || "unnamed") + " (" + cause + ")");
		attempt(TRIES);
	}

	// The screen pick is a PANEL event on the post-game page, not an unhandled one (pak11 registers it this way, live), so
	// it is registered the way that works and re-registered if the page panel is ever replaced.
	var hookedOn = null;
	function hook(panel) {
		if (!ok(panel) || panel === hookedOn) return;
		hookedOn = panel;
		try {
			$.RegisterEventHandler("CitadelPostGameSelectScreenIndex", panel, function () { wake("screen-pick"); });
		} catch (e) {
			say("the screen-pick event is not available here: " + e);
		}
	}

	// THE SCOREBOARD IS FOUND ONCE PER PAGE. Every look above did a FindChildTraverse, and Valve's own Panorama
	// performance notes name uncached DOM traversal as one of the ways a UI degrades over a long session (their CS2
	// issue also names event-handler accumulation and heavy blur). A cached panel that goes invalid is the signal to
	// look again — the same rule the HUD script's label follows.
	function scoreboardFor(panel) {
		if (ok(scoreCache)) return scoreCache;
		scoreCache = ok(panel) ? panel.FindChildTraverse("Scoreboard") : null;
		return scoreCache;
	}

	function idle() {
		var panel = page();
		hook(panel);
		// The replay probe lives here rather than on a pass: the footer exists whether or not a graph was ever read, and
		// this retries on the idle cadence until the footer is built, then never again (once per page show).
		dumpReplay();
		var up = pageVisible();
		/* IN A MATCH THIS MUST COST NOTHING WORTH MEASURING, AND IT USED TO COST ONE LOOK A SECOND FOR EVER. A two-hour
		   session read a boolean 7 200 times for a page nobody was looking at. Hidden now backs off to one look every
		   3 s — still well inside the 6 s the page waits for a board before it asks the box (`GAME_FIRST_MS`), so the
		   next match is never missed, and the engine's own wake-up events stay the fast path when they fire. */
		idleTimer = $.Schedule(up ? IDLE_S : IDLE_HIDDEN_S, idle);
		if (!up) { visible = false; return; }
		if (!visible) {
			visible = true;
			wake("visible");
			return;
		}
		if (watchTimer || (Date.now() - lastWake) < IDLE_WAKE_MS) return;
		// Up, and nothing looking: walk once, and arm again if the match on screen is not the one in the global. This is
		// the path with no event at all (a loaded match reopened), and the throttle is what keeps it from being a poll.
		var scoreboard = scoreboardFor(panel);
		var match = ok(scoreboard) ? readMatch(scoreboard) : null;
		if (!match) return;
		if (sent[boardKey(match)] && boardId() === String(match.id)) return;
		wake("visible-check");
	}

	// THE TWO ENGINE WAKE-UPS, each in its own try: a throw inside a try kills everything after it in the block, so one
	// registration must never share a try with another, nor with anything that matters.
	try {
		$.RegisterForUnhandledEvent("CitadelMatchDetailsUpdated", function (a, b) {
			wake("CitadelMatchDetailsUpdated", a !== undefined && a !== null ? a : b);
		});
	} catch (e) {
		say("the match-updated event is not available here: " + e);
	}
	try {
		$.RegisterForUnhandledEvent("CitadelPostGameSelectScreenIndex", function (a) {
			wake("CitadelPostGameSelectScreenIndex", a);
		});
	} catch (e) {
		say("the screen-pick event is not an unhandled event here: " + e);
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
				var key = boardKey(match);
				// SENT ONCE PER MATCH, AND THE KEY NAMES THE MATCH: a new match is a new id, so a new key, so it is never
				// blocked by the last one. What the key cannot see is the global: `$.PS2DBoard` holds one board, so opening
				// a match that was read an hour ago sets `sent` for it and leaves the global holding somebody else's
				// board — after which no URL could ever carry it again. So the guard is "this board is already where the
				// payload reads it", not "this match was read once": the duplicate it exists to stop is a second send of
				// the same board, and that is still stopped.
				if (!sent[key] || boardId() !== String(match.id)) {
					sent[key] = 1;
					say("the board is readable: match " + match.id + ", " +
						(match.teams[0].rows.length + match.teams[1].rows.length) + " rows, " +
						Math.floor(match.duration / 60) + " min");
					send(match.id, document(match));
					readGraphs(match);   // the band and the souls by source, a second pass; empty when unreadable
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
	visible = pageVisible();   // read once, so the first real transition is what wakes this, not the state it starts in
	attempt(TRIES);
	hook(page());
	idleTimer = $.Schedule(IDLE_S, idle);

	return { attempt: function () { wake("attempt() from the page"); } };
})();
