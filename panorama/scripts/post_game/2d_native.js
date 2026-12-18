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
	// STRIP FOR RELEASE: verbose capture logging (items rows, per-column view dumps). Set false and those lines stop.
	var DEBUG_CAPTURE = true;
	function say(msg) { if (!DEBUG_CAPTURE && /^(items |dump: view)/.test(msg)) return; $.Msg(TAG + " " + msg); }
	// "36,028" and "1 234" are text; the number is the digits. Same rule the board uses.
	function num(text) {
		var n = parseInt(String(text === undefined || text === null ? "" : text).replace(/[^0-9-]/g, ""), 10);
		return isFinite(n) ? n : 0;
	}

	// ================================ WHAT A TOOLTIP'S NUMBER ACTUALLY IS ================================
	//
	// "13,050" IS NOT THE ONLY SHAPE A VALUE COMES IN. Two tooltips from the owner's own client, 2026-12-18:
	//
	//   Crowd Control Received, 28:34 — Movement Slow 1.11s | Sleep 2.33s | Disarm 1.88s | Silence 1.30s | Stun 1.06s |
	//                                   Immobilize 0.56s
	//   Souls by Source, 32:39 — Troopers 13,050 (48%) | Team Catch-Up 3,906 (14%) | … | Denies 111 (0%) | total 27,015
	//
	// `num()` strips everything that is not a digit or a minus, which turns "2.33s" into 233 — the right answer by luck for
	// hundredths of a second, and the wrong one for "12.5s" (125 against 1250). And WORSE than a wrong number: the old
	// "is this text a number" test was `/^[-+]?[\d.,\s]+$/`, which a unit suffix fails, so "1.11s" read as a NAME and the
	// row then had no value at all — the whole tooltip was refused as "a row whose texts resolve to no number". Every
	// graph whose values carry a unit was therefore unreadable, not merely mis-scaled.
	//
	// SO A VALUE IS THREE THINGS: the integer, the unit printed beside it, and how many decimals it printed. `scale` is
	// what makes the integer exact: 2.33s is 233 at scale 2, 1.30s is 130 at scale 2 (the trailing zero is kept by the
	// scale, not lost in the number), and 13,050 souls is 13050 at scale 0. The page divides by 10^scale and prints the
	// unit, so "1.30s" comes back as "1.30s" and not as "1.3 souls".
	//
	// WHICH SEPARATOR IS WHICH. The last separator is the DECIMAL one when it is followed by one to three digits and either
	// the tooltip named a unit ("2.33s") or another separator came before it ("1.234,56"); otherwise a three-digit group
	// behind a separator is a thousands mark, which is how every count in this game is printed ("13,050", "1 234").
	function valueIn(text) {
		var raw = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").replace(/^ | $/g, "");
		if (!raw) return null;
		var hit = /^(-?[\d.,\u00A0 ]+?)\s*([A-Za-z%]{0,4})$/.exec(raw);
		if (!hit) return null;
		var core = hit[1].replace(/[\u00A0 ]/g, ""), unit = hit[2] || "", sign = 1;
		if (!/\d/.test(core)) return null;
		if (core.charAt(0) === "-") { sign = -1; core = core.slice(1); }
		var scale = 0, whole = core, last = Math.max(core.lastIndexOf("."), core.lastIndexOf(","));
		if (last >= 0) {
			var tail = core.slice(last + 1), rest = core.slice(0, last);
			var decimal = /^\d+$/.test(tail) && tail.length <= 3 && (tail.length !== 3 || unit || /[.,]/.test(rest));
			if (decimal) { scale = tail.length; whole = rest.replace(/[.,]/g, "") + tail; }
			else whole = core.replace(/[.,]/g, "");
		}
		if (!/^\d+$/.test(whole)) return null;
		var n = parseInt(whole, 10);
		if (!isFinite(n)) return null;
		return { value: sign * n, unit: unit, scale: scale };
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
			items: readItems(row),
			mvp: row.BHasClass("MVP_Rank1") ? 1 : row.BHasClass("MVP_Rank2") ? 2 : row.BHasClass("MVP_Rank3") ? 3 : 0,
			totals: row.BHasClass("TotalsRow")
		};
	}

	// ============================== THE ITEMS COLUMN ==============================
	//
	// WHAT THE STOCK ROW EXPOSES, from the probe of 2026-11-23 (detailed_postgame/live/20261123-item-icons-probe-6864.log):
	// the row holds an #ItemsContainer of CitadelModIcon panels, empty slots included; an icon carries NO item id and NO
	// name as a property or attribute, an empty slot's icon has none of the isWeapon/isArmor/isTech classes, and the
	// item's art is the icon's #ModIconImage (s2r://panorama/images/items/<branch>/<name>_psd.vtex). The one place an
	// item's identity exists natively beyond the art is the hover tooltip's text, which this pass does not open.
	//
	// SO AN ITEM IS READ AS ITS NUMERIC ID WHEN THE PANEL EXPOSES ONE — an attribute, a dialog variable or a property,
	// each guarded, because none has been seen live and a client may expose one — and OTHERWISE as the IMAGE NAME STEM of
	// its art ("…/items/weapon/spirit_shredder_bullets_psd.vtex" -> "spirit_shredder_bullets"). Empty slots are skipped by
	// their class, a slot that reads neither an id nor a stem is skipped rather than guessed, and the slots are joined by
	// "," in the container's own order (the stock order, which is purchase order). "" when nothing was read.
	var ITEM_ID_ATTRS = ["itemid", "item_id", "item"];
	var ITEM_ID_VARS = ["itemid", "item_id"];

	// The numeric id the icon exposes, or "". Only all-digit answers count: the provider's ids are large numerics, never
	// 0, so a defaulted 0 reads as absent rather than as an item.
	function itemIdOf(icon) {
		var i, text = "";
		for (i = 0; i < ITEM_ID_ATTRS.length; i++) {
			try { text = String(icon.GetAttributeString(ITEM_ID_ATTRS[i], "") || ""); } catch (e) { text = ""; }
			if (/^\d+$/.test(text) && text !== "0") return text;
			try { text = String(icon.GetAttributeInt(ITEM_ID_ATTRS[i], 0) || ""); } catch (e) { text = ""; }
			if (/^\d+$/.test(text) && text !== "0") return text;
		}
		for (i = 0; i < ITEM_ID_VARS.length; i++) {
			try { text = String(icon.GetDialogVariable(ITEM_ID_VARS[i]) || ""); } catch (e) { text = ""; }
			if (/^\d+$/.test(text) && text !== "0") return text;
		}
		try { text = String(icon.itemid === undefined || icon.itemid === null ? "" : icon.itemid); } catch (e) { text = ""; }
		return /^\d+$/.test(text) && text !== "0" ? text : "";
	}

	// The image name stem of the icon's art, or "". ROUTES, in order: the #ModIconImage child's src/defaultsrc/
	// texture/image attribute (the route the 2026-11-23 probe documented), then a breadth-first walk of the icon's
	// whole subtree reading those attributes and the inline background-image on every panel. The walk is the route
	// QOLLOCK's item mirror uses (ql_item_mirror/sources.js _findFirstImageSrcInTree) and it is the one that reads
	// this client's art: the 12/18 15:57 probe showed every filled slot as id=- stem=- on the first route while
	// QOLLOCK read the same icons fine in the same session. Bounded (64 panels, depth 6) — an icon is a handful of
	// panels and a runaway walk costs more than the read. `itemStemRoute` records which route answered, for the
	// one-time probe line in readItems.
	var itemStemRoute = "";
	function itemStemOf(icon) {
		var attrs = ["src", "defaultsrc", "texture", "image"], i;
		var image = null;
		try { image = icon.FindChildTraverse("ModIconImage"); } catch (e) { image = null; }
		if (ok(image)) {
			for (i = 0; i < attrs.length; i++) {
				var v = "";
				try { v = String(image.GetAttributeString(attrs[i], "") || ""); } catch (e) { /* next attribute */ }
				var hit = stemOf(v);
				if (hit) { itemStemRoute = "#ModIconImage " + attrs[i]; return hit; }
			}
		}
		var queue = [{ p: icon, d: 0 }], guard = 0;
		while (queue.length && guard++ < 64) {
			var cur = queue.shift();
			if (!ok(cur.p)) continue;
			for (i = 0; i < attrs.length; i++) {
				var av = "";
				try { av = String(cur.p.GetAttributeString(attrs[i], "") || ""); } catch (e) { /* next attribute */ }
				var h1 = stemOf(av);
				if (h1) { itemStemRoute = "subtree " + attrs[i] + " (depth " + cur.d + ")"; return h1; }
			}
			var bg = "";
			try { bg = String(cur.p.style.backgroundImage || ""); } catch (e) { /* no inline art */ }
			var h2 = stemOf(bg);
			if (h2) { itemStemRoute = "subtree background-image (depth " + cur.d + ")"; return h2; }
			if (cur.d >= 6) continue;
			var kids = [];
			try { kids = cur.p.Children ? cur.p.Children() : []; } catch (e) { kids = []; }
			for (i = 0; i < kids.length; i++) queue.push({ p: kids[i], d: cur.d + 1 });
		}
		return "";
	}

	// "url(\"s2r://panorama/images/items/weapon/spirit_shredder_bullets_psd.vtex\")" -> "spirit_shredder_bullets": the
	// last path segment, without its extension and without the _psd the art files carry.
	function stemOf(path) {
		var hit = /([^\/()"']+)\.(?:vtex|vsvg|png|jpe?g|webp)(?:[?"']|$)/i.exec(String(path || ""));
		if (!hit) return "";
		var stem = hit[1];
		return /_psd$/i.test(stem) ? stem.slice(0, stem.length - 4) : stem;
	}

	// An empty slot, by the same class test the Detailed PostGame board uses: none of isWeapon/isArmor/isTech. A class
	// read that throws is not evidence of an empty slot.
	function itemSlotEmpty(icon) {
		try { return !icon.BHasClass("isWeapon") && !icon.BHasClass("isArmor") && !icon.BHasClass("isTech"); } catch (e) { return false; }
	}

	// The row's items as one string: the ids (or stems) of its filled slots, joined by "," in the container's order.
	// LOGGED (2026-12-18): the first version failed silently on every route — no container, wrong panel type, the
	// empty-slot class test, no id and no stem all returned "" with no line in the log, which is why "no items" had
	// no evidence. Now: one summary line per row, plus a one-time detail probe of the first row's slots (panel type,
	// slot classes, id route, stem route) so the next boot says which route fails on this client.
	var itemsProbeDone = false;
	function readItems(row) {
		var container = null, kids = [], out = [], i, detail = [], firstIcon = null;
		try { container = row.FindChildTraverse("ItemsContainer"); } catch (e) { container = null; }
		if (!ok(container)) { say("items: no ItemsContainer under a row"); return ""; }
		try { kids = container.Children ? container.Children() : []; } catch (e) { kids = []; }
		for (i = 0; i < kids.length; i++) {
			var icon = kids[i], type = "", id = "", idAttr = "", stem = "", cls = "";
			if (!ok(icon)) continue;
			try { type = String(icon.paneltype || ""); } catch (e) { type = ""; }
			try { cls = (icon.BHasClass("isWeapon") ? "W" : "") + (icon.BHasClass("isArmor") ? "A" : "") + (icon.BHasClass("isTech") ? "T" : ""); } catch (e) { cls = "?"; }
			if (type !== "CitadelModIcon" || itemSlotEmpty(icon)) {
				if (!itemsProbeDone) detail.push(type + "[" + (cls || "-") + "] skipped");
				continue;
			}
			if (!firstIcon) firstIcon = icon;
			idAttr = itemIdOf(icon);
			stem = itemStemOf(icon);
			id = idAttr || stem;
			if (!itemsProbeDone) detail.push(type + "[" + (cls || "-") + "] id=" + (idAttr || "-") + " stem=" + (stem || "-") + (stem ? " via " + itemStemRoute : ""));
			if (id) out.push(id);
		}
		if (!itemsProbeDone) {
			itemsProbeDone = true;
			say("items probe: container kids=" + kids.length + (detail.length ? " | " + detail.join(" | ") : ""));
			/* DUMP-gated full subtree of the first filled icon plus its attributes (18:02 boot): every slot still
			   read id=- stem=- even with the subtree walk, so the next boot dumps what the icon actually carries
			   instead of guessing another route. The page-side provider merge covers items meanwhile. */
			if (DUMP && ok(firstIcon)) {
				dumpTree(firstIcon, 4, 200, "item icon");
				var vals = [];
				for (var a = 0; a < ATTRS.length; a++) {
					var av = "";
					try { av = String(firstIcon.GetAttributeString(ATTRS[a], "") || ""); } catch (e) { av = ""; }
					if (av) vals.push(ATTRS[a] + "=" + av.slice(0, 60));
				}
				say("dump: item icon attrs: " + (vals.length ? vals.join(" ") : "(all empty)"));
			}
		}
		say("items row: filled " + out.length + " of " + kids.length + (out.length ? " -> " + out.join(",") : ""));
		return out.join(",");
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
					player_healing: row.healing + row.barrier,
					// v4: the items column, as one string — the item ids (numeric when the panel exposes one, otherwise
					// the image name stem) joined by ",", in the row's own slot order; "" when no items were read.
					items: row.items || ""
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
	// player on one soul total, so neither row is "team 0"): each of those costs its own column, not the field. The band
	// keeps the columns that did read — one element per column in column order, null where a column did not read, so no
	// kept column shifts into another one's place — and is void only when no column read at all. The souls by source are
	// not all-or-nothing either, because each entry carries its own slot and a missing player costs that player, not the
	// field.
	var TIP_ID = "PostGameGraphTooltip";
	var FRAME_TRIES = 8;         // a tooltip fills a frame or two after its hover; eight frames unanswered is a miss
	/* THE SLOW 17-TYPE CAPTURE, OFF BY DEFAULT (owner direction 2026-12-18). It cannot work as a primary source on
	   this client — the Graphs screen cannot be forced open (no shown-screen signal reads there) — and its ~3
	   minutes of hover-cycling is the flicker source. The band is read by fastBandScan, with passBand as its
	   fallback; the other types come from the box replay parse, the provider and the archive documents as they
	   land, and the page upgrades in place (the subtle fade, verified). Every type the capture will not read is
	   marked failed with the reason through failUnreadTypes, so the page stops waiting for it from the game.
	   Set true to bring the type and source passes back on a client where screen forcing works. */
	var SLOW_GRAPH_TYPES = false;
	/* NAV-PRESS DIAGNOSTICS, OFF BY DEFAULT (18:25 boot). The tab probe and the mapping sweep press the carousel
	   nav buttons — and on this client those presses REALLY switch the visible screen: the 18:25 boot opened the
	   graph window by itself when the owner opened a match and left the carousel off the Scoreboard screen,
	   which is also what broke that boot's fast band scan. A diagnostic that visibly moves the owner's screen is
	   off unless explicitly enabled. forceScreen's name-based path is not a diagnostic and stays. */
	var DIAG_TABS = false;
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

	// ============================ THE SEVENTEEN TYPES THE DROPDOWN OFFERS ============================
	//
	// The owner's screenshot lists seventeen, and the page draws two of them today. This table is the order the pass reads
	// them in AND the order the page is told to expect them in (`$.PS2DBoard.graphs.order`): `soulsCollected` first — it is
	// the band pass's own forty hovers, so it costs nothing extra and lands first — then `soulsBySource`, then the rest in
	// the screenshot's order. Each entry is [the key the page is told, the type spec], and the spec is the shape this file
	// already had: [localization token, English label, the id seen live].
	//
	// WHERE THE IDS COME FROM, AND WHICH ONES ARE NOT GUESSED. Eight are measured: `Souls Collected` = 0 and
	// `Souls by Source` = 4 on this client, and 1/2/6/5/7/11 for Kills, Deaths, Healing, Damage Breakdown, Damage Dealt by
	// Type and Damage from Players were seen live on client 6864 by the sibling board (`mods/detailed-postgame`,
	// `pg_board.js` TL_GENERAL / TL_SOURCES / TL_DAMAGE / TL_DTYPE / TL_TAKEN). Those eight are only the FALLBACK: every
	// type is asked for by its own label first (idForLabel), which is the primary route for all seventeen. The nine
	// carrying -1 have never been identified on any client, so they are never set blind — `resolveType` refuses them and
	// the pass skips that type with one log line. The tokens on those nine are the expected names, and a wrong one is
	// harmless: `typeName` uses a token only when `$.Localize` resolves it, and falls back to the English label otherwise.
	// THE THIRD ELEMENT IS THE SERIES' DEFAULT UNIT, used when a tooltip's rows print no unit of their own: "souls" for the
	// souls graphs, "health" for healing, "damage" for damage, "count" for the ones that count events, "s" for the crowd
	// control (whose rows print "2.33s" and therefore override this with the unit and the scale they carry). The page maps
	// the token; a token it does not know is printed after the number as it stands.
	var GRAPH_TYPES = [
		["soulsCollected", TYPE_SOULS, "souls"],
		["soulsBySource", TYPE_SOURCES, "souls"],
		["soulsPerMinute", ["#Citadel_GraphType_NetWorthPerMinute", "Souls per Minute", -1], "soulsPerMin"],
		["kills", ["#Citadel_GraphType_Kills", "Kills", 1], "count"],
		["deaths", ["#Citadel_GraphType_Deaths", "Deaths", 2], "count"],
		["healing", ["#Citadel_GraphType_Healing", "Healing", 6], "health"],
		["laneStats", ["#Citadel_GraphType_LaneStats", "Lane Stats", -1], "count"],
		["permanentBuffs", ["#Citadel_GraphType_PermanentBuffs", "Permanent Buffs", -1], "count"],
		["damageBreakdown", ["#Citadel_GraphType_DamageBreakdown", "Damage Breakdown", 5], "damage"],
		["damageDealtByType", ["#Citadel_GraphType_DamageType", "Damage Dealt by Type", 7], "damage"],
		["healingByType", ["#Citadel_GraphType_HealingType", "Healing by Type", -1], "health"],
		["regenByType", ["#Citadel_GraphType_RegenType", "Regen by Type", -1], "health"],
		["damageToPlayers", ["#Citadel_GraphType_DamageDealt", "Damage to Players", -1], "damage"],
		["damageFromPlayers", ["#Citadel_GraphType_DamageTaken", "Damage from Players", 11], "damage"],
		["damageMitigatedBySource", ["#Citadel_GraphType_DamageMitigated", "Damage Mitigated by Source", -1], "damage"],
		["crowdControlDealt", ["#Citadel_GraphType_CCDealt", "Crowd Control Dealt", -1], "s"],
		["crowdControlReceived", ["#Citadel_GraphType_CCReceived", "Crowd Control Received", -1], "s"]
	];
	// Three unanswered columns in one type is a shape this file does not read, not a slow frame: the rest of the type is
	// abandoned without hovering it (see readOneType), so a type that cannot be read costs three tooltips, not forty.
	var FAULT_LIMIT = 3;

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
	var DUMP = false;            // release build: the shape is known. The 18:25 boot answered the open probes —
	                             // the item icon carries no readable id/stem/art attribute anywhere in its subtree
	                             // (ModIconImage present, every attribute and inline style empty), and no shown-screen
	                             // signal reads on the carousel — so the DUMP-gated walkers (page dump, replay sweep
	                             // of ~4000 panels every wake, tab probe) are off. Re-enable for one boot if a new
	                             // shape question appears.
	/* LINES PER PAGE SHOW. It was 700, and that was enough for three deep dumps of the graph area — 222 `dump:` lines have
	   been read out of the console and every one of them was the graph. The one-shot PAGE dump below is 4000, and it runs
	   FIRST (see readGraphs), so this ceiling has to sit above it or the page would be cut off exactly where the question is:
	   the scoreboard rows are behind the header, four carousel screens and the panels this mod mounts. 4200 leaves the page
	   its 4000 and 200 for the graph root, the canvas and the tooltip, which is more than those needed when they were the
	   only dumps. If the page alone eats the budget, the graph dumps say so in one line each and the page's dump is the one
	   that survives — which is the right way round while `#PlayerColor` is still an open question. */
	var DUMP_MAX = 4200;
	var dumped = { page: false, root: false, tooltip: false, canvas: false, switch: false, replay: false, switchPage: false, switchRows: false, pressed: false };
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
	var graphFault = "";         // why the band pass gave up, if it did: "notooltip", "empty", "shape", "names" or "pairing" ("totals" maps to "pairing")
	// THE LAST CLOCK THIS WHOLE PASS READ, whatever the type. Every type is read over the same forty columns, so the last
	// column's clock is the match duration for all of them and a column's own clock is unique to it — which makes the
	// previous clock the right evidence that a tooltip has been re-drawn, INCLUDING the first column after a type change,
	// where the tooltip on screen may still be the previous type's last column. Seeded chain: the band pass leaves its last
	// clock here, and each type starts its walk from it.
	var graphClock = -1;
	var lastRows = -1;           // the last tooltip row count this pass actually saw: 2 means the team view
	var graphState = null;       // the graphs pass that is running, so a wake can cancel it; see wake()
	/* THE PASS STATE, SHARED WITH THE HOST PAGE. graphState itself is this file's own variable, but 2d_poststats.js
	   has to know when a pass is driving the native UI: while one runs, its watch re-asserts the tooltip hold and
	   the leak hide every fraction of a second instead of every 5 s, because the pass hovers a column every few
	   frames and each hover can re-show the stock tooltip over the open page. Every set and clear of graphState
	   goes through this setter so the shared flag can never drift from the real state. */
	function setGraphState(state) {
		graphState = state;
		try { $.PS2DGraphsPass = !!state; } catch (e) { /* no shared scope */ }
	}
	/* THE HOST PAGE'S HANDLES, shared through $ like $.PS2DBoard. Every call site guards the global inline
	   (try { if ($.PS2DRehideTooltips) ... } catch (e) {}) — the same convention as $.PS2DBoard reads, and what
	   keeps the node harnesses' extracted-function sandboxes working, where $ is a stub without the handle.
	   PS2DRehideTooltips is called in the same frame as each capture hover and read: the 18:02 boot showed the
	   stock code re-shows the tooltip inside the hover's own frame, and a watch tick up to 250 ms later was the
	   flicker window (62 re-hides in 16 s). The host's entry point re-asserts its opacity holds only while its
	   page is open, so a capture running with the page closed leaves the native screen alone. PS2DCancelGraphsPass
	   is called by the host on a real close (dropPage with cancelPass): a pass left running keeps hovering and
	   re-showing tooltips over whatever screen the owner moved to; the cancel is this file's own wake-cancel
	   path, which releases the pass's hover via unhover. */
	try {
		$.PS2DCancelGraphsPass = function () {
			if (graphState) { graphState.cancelled = true; setGraphState(null); unhover(); }
		};
	} catch (e) { /* no shared scope */ }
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
			// valueIn, not num(): a token parse that meets "2.33s" must not read it as a name and lose the row (see valueIn).
			var parsed = valueIn(rest[i + 1]);
			rows.push({ name: rest[i], value: parsed ? parsed.value : 0, hero: 0, color: "", pct: null,
				unit: parsed ? parsed.unit : "", scale: parsed ? parsed.scale : 0 });
		}
		var whole = total === null ? null : valueIn(total);
		return { time: secs(tokens[at]), rows: rows, total: whole ? whole.value : null, sig: tokens.join("|") };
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

	// ONE ROW: {name, hero, color, value, pct, unit, scale}, or null when the row says nothing this file can use.
	// The value is the LAST text that parses as a value (see valueIn: "13,050", "2.33s") and the percent is the text with a
	// "%" in it, so the shape is decided by what the texts are rather than by how many there are — which is what lets the
	// same walk read a player row (two texts, no name), a named category row (three texts: name, value, percent) and a
	// timed row ("Movement Slow 1.11s") without a class name to tell them apart.
	function tipRow(panel) {
		var texts = textsOf(panel), value = null, pct = null, name = "", unit = "", scale = 0, i;
		for (i = 0; i < texts.length; i++) {
			if (texts[i].indexOf("%") >= 0) { pct = Math.abs(num(texts[i])); continue; }
			if (/^\d+:\d\d$/.test(texts[i])) continue;             // a clock inside a row is the column's time
			var parsed = valueIn(texts[i]);
			if (parsed) { value = parsed.value; unit = parsed.unit; scale = parsed.scale; }
			else if (!name) name = texts[i];
		}
		// A value that arrives after the name (name, value, percent) leaves `value` as the last number, which is the one
		// wanted; a row that is a name and a percent only has no number, and is not a series row.
		if (value === null) return null;
		return { name: name, hero: heroOf(panel), color: barColour(panel), value: value, pct: pct === null ? 0 : pct,
			unit: unit, scale: scale };
	}

	// A CONTAINER IS A ROW WHEN IT IS MADE OF A BAR AND A HERO — the only mark this client gives a *player* row (§46 dump:
	// every player row is `#ColorBar`, `#HeroImage`, value, percent, in that order, and the containers themselves carry no
	// class) — OR when it is a NAME AND A NUMBER, which is what the category rows are: "Troopers 13,050 (48%)",
	// "Movement Slow 1.11s", "Bullet Resist 5,368 (61%)" (the owner's tooltips, 2026-12-18). A client that names its rows in
	// text still has the bar and the hero, so this finds those rows too; and it refuses a container of rows, which is what a
	// group of two category rows under one wrapper would look like (the wrapper has no numbers of its own).
	function holdsRow(panel) {
		var kids = ok(panel) && panel.Children ? panel.Children() : [];
		for (var i = 0; i < kids.length; i++) if (isRow(kids[i])) return true;
		return false;
	}

	function isRow(panel) {
		if (!ok(panel)) return false;
		var kids = panel.Children ? panel.Children() : [], bar = false, hero = false, numbers = 0, texts = 0, i;
		for (i = 0; i < kids.length; i++) {
			var id = idOf(kids[i]);
			if (id === TIP_BAR) { bar = true; continue; }
			if (id === TIP_HERO) { hero = true; continue; }
			if (typeOf(kids[i]) !== "Label") continue;
			var text = String(kids[i].text === undefined || kids[i].text === null ? "" : kids[i].text);
			text = text.replace(/\s+/g, " ").replace(/^ | $/g, "");
			if (!text) continue;
			texts++;
			if (valueIn(text)) numbers++;
		}
		if (bar || hero) return true;
		// TWO TO FOUR TEXTS, at least one of them a number: a row is a name and a number ("Movement Slow 1.11s"), or a
		// name, a number and a percent ("Troopers 13,050 (48%)"), and never a flat list — a tooltip whose rows are bare
		// labels in one container would otherwise read as ONE row, which is exactly the misalignment the token parse below
		// is kept for.
		if (texts >= 2 && texts <= 4 && numbers >= 1) return !holdsRow(panel);
		return false;
	}

	// THE TOOLTIP, READ BY ITS STRUCTURE -> { time, rows, total, sig } or null, with `tipFault` saying why not.
	// The rows live under `Contents`; the clock row is the first child that holds one clock-shaped text, and a lone number
	// in that same shape is the tooltip's TOTAL — which is a real field on the owner's client: the souls by source ends
	// "… | Denies 111 | 27,015" (2026-12-18, 32:39) and the damage mitigated ends "… | Evasion 58 | 8,868". A row whose
	// texts do not resolve to a number is refused WHOLE rather than dropped — a sum with a player silently missing is a
	// lead that never happened — and the refusal is logged so the shape can be fixed rather than guessed at.
	function tipStructure() {
		var tip = tooltip();
		if (!ok(tip)) { tipFault = "there is no tooltip panel"; return null; }
		try { if (tip.visible === false) { tipFault = "the tooltip is not visible"; return null; } } catch (e) { /* drawn */ }
		var contents = tip.FindChildTraverse(TIP_CONTENTS);
		var root = ok(contents) ? contents : tip;
		var time = -1, total = null, rows = [], i;
		function walk(panel, depth) {
			if (!ok(panel) || depth > 8) return;
			try { if (panel.visible === false) return; } catch (e) { /* drawn */ }
			var kids = panel.Children ? panel.Children() : [];
			// the clock row is one child and that child is a clock; a lone number in the same place is the total
			if (kids.length === 1 && typeOf(kids[0]) === "Label") {
				var only = textsOf(panel)[0] || "";
				if (secs(only) >= 0 && time < 0) { time = secs(only); return; }
				var lone = valueIn(only);
				if (lone && total === null) { total = lone.value; return; }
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
			tipFault = "no row built of a #" + TIP_BAR + ", a #" + TIP_HERO + " or a name and a number under " +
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
		return { time: time, rows: rows, total: total, sig: sig };
	}

	// WHICH READER ANSWERS. Structure first — the row shapes this client actually draws — and the token parse only when the
	// walk cannot answer, because on this client the token parse is the one that misaligns. Both are counted per pass, so
	// the log can say which one a press used instead of this file assuming it.
	function readTip() {
		tipFault = "";
		var struct = tipStructure();
		// Re-hide after a successful read too: a show that landed between the hover and this read is caught here,
		// in the same frame, rather than at the next watch tick. Opacity 0 does not affect the text read (proven:
		// the 18:02 boot read 40 of 40 columns with the holds active). Guarded inline, like every shared-global
		// access here, so the harness sandboxes (stub $) stay working.
		if (struct) { tipUse.structure++; try { if ($.PS2DRehideTooltips) $.PS2DRehideTooltips(); } catch (e) {} return struct; }
		var text = tipRows();
		if (text) { tipUse.text++; try { if ($.PS2DRehideTooltips) $.PS2DRehideTooltips(); } catch (e) {} return text; }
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
			// SAME-FRAME RE-HIDE: the C++ show happened inside the dispatch above, so re-asserting the host's holds
			// here — before this frame renders — is what closes the flicker window the watch tick could not.
			// Guarded inline, like every shared-global access here (harness sandboxes carry a stub $).
			try { if ($.PS2DRehideTooltips) $.PS2DRehideTooltips(); } catch (e) { /* host not present */ }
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

	// THE ID A TYPE RESOLVES TO, AND HOW — or null when nothing names it. `typeId` answers a number for a type this file
	// has always read; this one has to answer "I do not know", because fifteen of the seventeen have never been set on this
	// client: the dropdown's own menu is asked first, the id seen live is the same fallback TYPE_SOULS has always used, and
	// a type carrying neither is refused rather than pointed at whatever `type_-1` happens to be.
	function resolveType(graphs, spec) {
		var found = idForLabel(graphs, typeName(spec));
		if (found >= 0) return { id: found, how: "the dropdown names it" };
		if (typeof spec[2] === "number" && spec[2] >= 0) return { id: spec[2], how: "the id seen live" };
		return null;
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
			if (sums) how = "colours";
		}
		/* WHEN THE COLOUR ROUTE CANNOT ANSWER — no scoreboard colour names a player, or a row's colour names nobody on
		   it, or one player twice — the column FALLS THROUGH to the routes that need no colour identity instead of being
		   dropped: two rows pair against the team totals, and rows that carry text names are placed by those names, which
		   is the text parse that answered before the colour map existed. A column drops only when none of the three
		   routes can place it. */
		if (!sums) {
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
	/* FAST BAND SCAN — the soul-lead band in a handful of frames instead of ~10 s. TECHNIQUE ADAPTED FROM
	   Hanturaya's Detailed PostGame (mods/detailed-postgame, pg_board.js `scan`/`runJobs`, Apache-2.0 — see that
	   tree's LICENSE; attributed per its terms, not copied wholesale: the reading reuses this file's own
	   hover/readTip/columnTotals and the band shape is ours). His live log proves the shape: "[DPS] scan done in
	   336 ms, 3 frames, 3 retries, 0 failed: 40 lead points". The two differences that make it fast:
	   1. ACT AND CHECK IN THE SAME TURN. The C++ fills the stock tooltip inside the onmouseover dispatch (this
	      file's own hover comment says so), so the read can happen immediately after the hover; our runList
	      schedules a frame between every act and check, which alone costs ~2 frames a column. A column that has
	      not answered yet is retried on the next frame ($.Schedule(0)), like his runJobs.
	   2. FRESHNESS BY SIGNATURE. This file's tip sig carries the tooltip's clock, so "the sig changed" subsumes
	      passBand's per-column clock wait, and a stale tooltip (still the previous column's) is rejected the
	      same way — while a flat stretch whose VALUES repeat is accepted, which is what used to burn every
	      frame attempt.
	   The scan reads the graph AS IT IS — no dropdown, no view press, no screen forcing — and identifies the
	   souls graph by passBand's own evidence: the last column must pair with this match's team totals
	   (columnTotals with checkTotals). It succeeds ONLY on a complete read (every column plus the
	   identification); any hole or a failed identification hands back null and the proven passBand runs
	   unchanged, so the fast path is strictly an optimization. Nothing on the panel is changed, so there is
	   nothing to restore; the probe bookkeeping passBand keeps for restoreGraph (viewState) is mirrored from
	   the identification read. On success the band goes out through the channels that already exist, at once:
	   publishGraph (the #gs= stream an open page is polling) and board.band/board.bandAt (URL payloads and
	   WANT:BAND answers) — not at the end of the ~3-minute pass. The same-frame re-hide in hover() and
	   readTip() applies to every hover here, so the tooltip is only ever open inside the frame that read it. */
	function fastBandScan(match, state, onDone) {
		var graphs = graphRoot(), cols = columns(graphs);
		if (!ok(graphs) || cols.length < 2) { onDone(null); return; }
		graphFault = "";
		lastRows = -1;
		saidOnce = {};
		tipUse = { structure: 0, text: 0 };
		var totals = [match.teams[0].totals.stats.souls, match.teams[1].totals.stats.souls];
		var map = colourMapFor(match);
		var last = cols.length - 1, t0 = Date.now();
		var pairs = [], times = [], final = null, finalTime = -1;
		var prevSig = "", kept = 0, retries = 0, frames = 0;
		var lastFault = "", lastSig = "";   // the why, for the one always-on failure line (DUMP is off in release)
		/* The last column first: it is the identification read (its pair must match the team totals) and its row
		   count is the probe bookkeeping passBand keeps for restoreGraph. */
		var order = [-1], i;
		for (i = 0; i < last; i++) order.push(i);
		var at = 0, tries = 0;

		function finish(band, why) {
			var ms = Date.now() - t0;
			if (!band) {
				say("fast band scan: no band (" + why + "; last tooltip: " + (lastFault || "no fault recorded") +
					(lastSig ? " | " + lastSig : "") + ") after " + ms + " ms, " + kept + " of " + cols.length +
					" columns — the slow pass reads it");
				onDone(null);
				return;
			}
			say("fast band scan: " + kept + " of " + cols.length + " columns in " + ms + " ms, " + frames +
				" frame(s), " + retries + " retries");
			onDone(band);
		}

		function column(index) {
			if (state.cancelled) { finish(null, "cancelled"); return; }
			var isLast = index < 0, col = cols[isLast ? last : index];
			/* Act and check in the same turn. */
			try { hover(col); } catch (e) { /* counted as a failed read below */ }
			var tip = null, got = null;
			try { tip = readTip(); } catch (e) { tip = null; }
			lastFault = tipFault;
			if (tip) lastSig = String(tip.sig).slice(0, 140);
			if (tip && tip.rows.length && tip.sig !== prevSig) {
				try { got = columnTotals(tip, map, match, totals, isLast); } catch (e) { got = null; }
			}
			if (got && got.pair) {
				prevSig = tip.sig;
				if (tip.time >= 0) graphClock = tip.time;
				kept++;
				lastRows = tip.rows.length;
				if (isLast) {
					final = got.pair;
					finalTime = tip.time;
					/* The probe bookkeeping passBand's first step keeps, so restoreGraph and the type passes'
					   view presses see the state they would have seen after passBand. */
					if (viewState.saved === null) {
						viewState.saved = tip.rows.length === 2;
						viewState.now = viewState.saved;
					}
				} else {
					pairs[index] = got.pair;
					times[index] = tip.time;
				}
				at++; tries = 0;
				advance();
				return;
			}
			/* Not answered yet, or not this match's souls graph. Retry on the next frame; any column exhausting
			   its tries — above all the identification column — ends the fast path and hands the band to the
			   slow pass, which retries properly. */
			retries++;
			if (tries >= FRAME_TRIES) {
				finish(null, isLast ? ((got && got.why) || tipFault || "the last column did not read")
					: "column " + index + " did not read");
				return;
			}
			tries++;
			frames++;
			$.Schedule(0, function () { column(index); });
		}

		function advance() {
			if (at >= order.length) {
				/* Complete read only: the band in column order, the last column last — passBand's shape. Out
				   through the existing channels, now: the series for the #gs= stream (passBand's shape) and
				   board.band/board.bandAt for URL payloads and WANT:BAND answers. */
				var band = [], k;
				for (k = 0; k < last; k++) band.push(pairs[k][0] - pairs[k][1]);
				band.push(final[0] - final[1]);
				var board = boardNow(match);
				if (board) { board.band = band; board.bandAt = Date.now(); }
				var collected = [], resolved = resolveType(graphs, TYPE_SOULS);
				for (k = 0; k < last; k++) {
					collected.push({ t: times[k], rows: [
						{ slot: 0, hero: 0, color: "", value: pairs[k][0] },
						{ slot: 1, hero: 0, color: "", value: pairs[k][1] }
					] });
				}
				collected.push({ t: finalTime, rows: [
					{ slot: 0, hero: 0, color: "", value: final[0] },
					{ slot: 1, hero: 0, color: "", value: final[1] }
				] });
				publishGraph(match, {
					id: "soulsCollected", label: typeName(TYPE_SOULS), engineId: resolved ? resolved.id : -1,
					kind: "pair", unit: "souls", scale: 0,
					columns: collected, total: [final[0], final[1]], at: Date.now()
				});
				finish(band, "");
				return;
			}
			column(order[at]);
		}

		advance();
	}

	function passBand(match, state, onDone) {
		var graphs = graphRoot(), cols = columns(graphs);
		if (!ok(graphs) || cols.length < 2) { onDone(null); return; }
		var totals = [match.teams[0].totals.stats.souls, match.teams[1].totals.stats.souls];
		var last = cols.length - 1, prev = "", pairs = [], times = [], final = null, finalTime = -1, sawRows = -1;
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
					return { sig: tip.sig, pair: got.pair, rows: tip.rows.length, how: got.how, time: tip.time };
				},
				take: function (got) {
					prev = got.sig;
					// `got` is what check() handed over, and it carries the tooltip's clock as `time`. This line used to
					// read `tip.time` — but `tip` is check's own local and does not exist in this closure, so every take
					// threw "ReferenceError: tip is not defined" before a single column was kept (live, match 155953240:
					// forty columns read, forty takes thrown, "0 of 40 column(s) kept").
					if (got.time !== undefined && got.time >= 0) { prevTime = got.time; graphClock = got.time; }
					seen.kept++;
					seen.how[got.how] = (seen.how[got.how] || 0) + 1;
					if (!seen.few || got.rows < seen.few) seen.few = got.rows;
					if (got.rows > seen.many) seen.many = got.rows;
					if (index < 0) {
						final = got.pair;
						finalTime = got.time;
						// THE IDENTIFICATION, ON THE EVIDENCE. The dropdown's own answer is a convenience that does not even
						// arrive on this client; what makes this the souls graph is that its last column is this match's two
						// team totals, to within a soul or two — stated in two rows in the team view, or added up from one row
						// per player through the colours the scoreboard gave them. Said out loud either way, with the shape.
						say("the souls graph is showing: " + where + " " +
							(got.how === "colours" ? "adds up from " + got.rows + " player rows by their colours to"
								: got.how === "pair" ? "pairs with" : "adds up from " + got.rows + " named rows to") +
							" the team totals (" + final[0] + " / " + final[1] + " against " + totals[0] + " / " + totals[1] + ")");
					} else { pairs[index] = got.pair; times[index] = got.time; }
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
				if (tip.time !== undefined && tip.time >= 0) { prevTime = tip.time; graphClock = tip.time; }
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
			/* A PARTIAL BAND IS KEPT, NOT VOIDED. One element per column, in column order, and null where the column did
			   not read — so a kept column never moves into an unread one's place and the lead drawn at a column is that
			   column's own. The old rule voided all forty columns over one gap. THE HOST MUST PACK A null AS AN EMPTY
			   ELEMENT, NOT AS 0 (Number(null) is 0): an empty element means "this column did not read", which is not a
			   level game. The band is delivered when at least one column read. */
			var band = [], i;
			for (i = 0; i < last; i++) band.push(pairs[i] ? pairs[i][0] - pairs[i][1] : null);
			band.push(final ? final[0] - final[1] : null);
			if (!seen.kept) { failGraph(match, "soulsCollected", graphFault || "the band"); onDone(null, graphFault); return; }
			/* THE FIRST SERIES, OUT OF THE HOVERS ALREADY SPENT. `soulsCollected` is what the band pass has just read at
			   every column, so it is published here rather than read again by the type pass: forty more hovers would buy the
			   page nothing it does not now have, and would push the series it draws the timeline from behind fifteen others.
			   The rows are the two team numbers `columnTotals` resolved — not the tooltip's raw rows, whose team order is
			   only known while `pairOf` is deciding it — so `slot` is the team and this series is `kind: "pair"`.
			   THE SERIES IS STILL ALL-OR-NOTHING, unlike the band: a series column carries its own clock, and a curve
			   drawn through a column that never answered would be a lead that never happened. It is published only when
			   every column read; a partial band records the shortfall in `failed` instead. */
			if (allRead && seen.kept === cols.length) {
				var collected = [], resolved = resolveType(graphs, TYPE_SOULS);
				for (i = 0; i < last; i++) {
					collected.push({ t: times[i], rows: [
						{ slot: 0, hero: 0, color: "", value: pairs[i][0] },
						{ slot: 1, hero: 0, color: "", value: pairs[i][1] }
					] });
				}
				collected.push({ t: finalTime, rows: [
					{ slot: 0, hero: 0, color: "", value: final[0] },
					{ slot: 1, hero: 0, color: "", value: final[1] }
				] });
				publishGraph(match, {
					id: "soulsCollected", label: typeName(TYPE_SOULS), engineId: resolved ? resolved.id : -1,
					kind: "pair", unit: "souls", scale: 0,
					columns: collected, total: [final[0], final[1]], at: Date.now()
				});
			} else {
				failGraph(match, "soulsCollected", "a partial band: " + seen.kept + " of " + cols.length + " columns read");
			}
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
	// TAB FORCING (owner request 2026-12-18, log-proven): the 04:40 boot's graphs pass read 0 of 17 types while the
	// band read 40 columns fine — the type dropdown's menu and the stock tooltip only answer on the carousel screen
	// that is SHOWN, and that boot the native screen never sat on Graphs. Tree reads (graphRoot, columns, rows) work
	// from any screen — the carousel keeps all four — but menus and tooltips only answer on the shown one. So before
	// the graphs pass we press the nav button for the Graphs screen, and restore the reader's screen in over().
	// Buttons are identified by their tooltip text ("Scoreboard", "Graphs", … — the owner's screenshot shows the
	// "Scoreboard" tooltip on the nav row), pressed with the same three forms pressSwitchPage uses.
	var screenState = { current: null, saved: null };
	var forcingScreen = false, lastForceAt = 0;
	/* INDEX-BASED TAB FORCING (the pak-197 plan, implemented 2026-12-18 from the 15:57 boot log). On this client
	   every nav button's tooltip attributes read empty, so forceScreen's name match cannot fire. What DOES read on
	   this client, from the same boot's page dump: the carousel's screens are named children of #ScreensCarousel
	   (MVPScreen, Team1Screen, Team2Screen, ScoreboardScreen, GraphsScreen), and every nav press fires
	   CitadelPostGameSelectScreenIndex with the shown screen's index — which hook() already records in
	   screenState.current (pak 195), even while forcingScreen. The sweep below presses each nav button once per
	   page life, reads which screen the event names, and caches name -> button index; forceScreen then presses the
	   index. The name-based path stays the first attempt — it works on clients whose attributes read. */
	var navIndexByName = {}, navButtonByScreen = {}, navMapDone = false, mapNavWarned = false;
	function carouselScreens() {
		var root = page();
		var car = ok(root) ? root.FindChildTraverse("ScreensCarousel") : null;
		var kids = [];
		try { kids = ok(car) && car.Children ? car.Children() : []; } catch (e) { kids = []; }
		return kids;
	}
	function screenNameOf(panel) {
		var id = "";
		try { id = String(panel.id || ""); } catch (e) { id = ""; }
		return id.replace(/Screen$/i, "");
	}
	/* DUMP-gated: what the carousel root looks like after a press — deepened after the 18:02 boot, where every
	   screen read visible=true with an empty class and the screen-pick event never fired, so neither signal
	   could name the shown screen. Now also each screen's actuallayout/actualxpos/actualypos, inline opacity and
	   hittest, the carousel's child order, and the focused panel — any one of which could be the discriminating
	   signal. If none of these moves on a real press either, UI-driven tab forcing has no signal on this client. */
	function dumpScreenStates(tag) {
		if (!DUMP) return;
		var screens = carouselScreens();
		for (var i = 0; i < screens.length; i++) {
			var vis = "?", cls = "", lay = "", x = "?", y = "?", op = "?", hit = "?";
			try { vis = String(screens[i].visible); } catch (e) { /* unreadable */ }
			try { cls = String(screens[i].GetAttributeString("class", "") || ""); } catch (e) { /* unreadable */ }
			try { lay = String(screens[i].actuallayout || ""); } catch (e) { /* unreadable */ }
			try { x = String(screens[i].actualxpos); y = String(screens[i].actualypos); } catch (e) { /* unreadable */ }
			try { op = String(screens[i].style.opacity); } catch (e) { /* unreadable */ }
			try { hit = String(screens[i].hittest); } catch (e) { /* unreadable */ }
			say("dump: tab map " + tag + ": screen " + i + " " + screenNameOf(screens[i]) + " visible=" + vis + " class=\"" + cls +
				"\" layout=" + lay + " pos=" + x + "," + y + " opacity=" + op + " hittest=" + hit);
		}
		try {
			var car = ok(page()) ? page().FindChildTraverse("ScreensCarousel") : null;
			var kids = ok(car) && car.Children ? car.Children() : [], order = [];
			for (var k = 0; k < kids.length; k++) order.push(screenNameOf(kids[k]) || ("#" + k));
			say("dump: tab map " + tag + ": carousel child order " + order.join(" > "));
		} catch (e) { /* unreadable */ }
		try {
			var focus = $.GetFocusPanel ? $.GetFocusPanel() : null;
			say("dump: tab map " + tag + ": focused panel " + (ok(focus) ? String(focus.id || focus.paneltype || "?") : "none"));
		} catch (e) { /* unreadable */ }
	}
	/* DEEPER PRESS PROBE (18:02 boot): the sweep's presses all "gave no screen-pick change" — but the log also
	   showed form 0 threw and form 1 (SetFocus) was only "accepted", so possibly no press happened at all. Try
	   each press form on its own, on nav index 0, with the full screen state dumped before and after each, so
	   the next boot's log shows which form actually presses and what changes on the carousel when it does.
	   DUMP-gated, once per page life, inside the sweep's guards. */
	function probeNavPressForms(btns) {
		if (!DUMP || !DIAG_TABS || !btns.length) return;
		var forms = [
			["DispatchEvent Activated", function (b) { $.DispatchEvent("Activated", b); }],
			["DispatchPanelEvent onactivate", function (b) { $.DispatchEvent("DispatchPanelEvent", b, "onactivate"); }],
			["DispatchEvent Activate", function (b) { $.DispatchEvent("Activate", b); }],
			["SetFocus", function (b) { if (typeof b.SetFocus !== "function") throw new Error("no SetFocus"); b.SetFocus(); }]
		];
		for (var f = 0; f < forms.length; f++) {
			say("dump: tab probe: form " + f + " (" + forms[f][0] + ") on nav index 0");
			dumpScreenStates("before form " + f);
			forcingScreen = true; lastForceAt = Date.now();
			try { forms[f][1](btns[0]); say("dump: tab probe: form " + f + " accepted"); }
			catch (e) { say("dump: tab probe: form " + f + " threw: " + e); }
			forcingScreen = false; lastForceAt = Date.now();
			dumpScreenStates("after form " + f);
		}
	}
	/* THE MAPPING SWEEP, once per page life — five presses, not per pass. Each press is wrapped in the same guards
	   forceScreen uses, so the sweep cannot re-enter wake: forcingScreen around the press, and lastForceAt stamped
	   so the 800 ms window in wake swallows any late screen-pick event. A mapping is recorded only when the event
	   index CHANGED across the press — a stale read must not map five buttons to one screen. The reader's screen is
	   put back at the end. If the event proves asynchronous on a client, the sync reads map nothing and the
	   DUMP screen-state dumps plus the settled re-read at +0.5 s are what the next boot's log answers with. */
	function mapNavButtons(why) {
		if (navMapDone) return;
		if (!DIAG_TABS) {
			/* No sweep, no presses: the mapping is a diagnostic and the presses are visible screen switches. */
			if (!mapNavWarned) {
				mapNavWarned = true;
				say("tab force: nav-press diagnostics are off (DIAG_TABS=false) — no mapping sweep, no presses");
			}
			return;
		}
		navMapDone = true;
		var btns = navButtons(), screens = carouselScreens();
		var readerScreen = screenState.current;
		say("tab force: mapping " + btns.length + " nav buttons to screens (" + why + ")");
		probeNavPressForms(btns);
		for (var i = 0; i < btns.length; i++) {
			var before = screenState.current;
			forcingScreen = true; lastForceAt = Date.now();
			var pressed = pressNavButton(btns[i], "map nav index " + i);
			forcingScreen = false; lastForceAt = Date.now();
			var idx = screenState.current;
			var changed = (idx !== before);
			var name = (changed && typeof idx === "number" && screens[idx]) ? screenNameOf(screens[idx]) : "";
			if (name) { navIndexByName[name.toLowerCase()] = i; navButtonByScreen[idx] = i; }
			say("tab force: nav index " + i + " " + (name ? "shows " + name :
				(changed ? "changed the screen index to " + idx + " (unnamed screen)" : "gave no screen-pick change (still " + before + ")")) +
				(pressed ? "" : " (press refused)"));
			dumpScreenStates("after press " + i);
		}
		// Put the reader back on the screen they were on before the sweep.
		if (typeof readerScreen === "number" && btns.length) {
			var back = navButtonByScreen[readerScreen];
			if (back === undefined) back = readerScreen;
			if (btns[back]) {
				forcingScreen = true; lastForceAt = Date.now();
				pressNavButton(btns[back], "restore the reader's screen after the mapping sweep");
				forcingScreen = false; lastForceAt = Date.now();
			}
		}
		// Settled re-read: if the screen-pick event lands late, this is where the log says so.
		$.Schedule(0.5, function () {
			var idx = screenState.current, screens2 = carouselScreens();
			var name = (typeof idx === "number" && screens2[idx]) ? screenNameOf(screens2[idx]) : "";
			if (DUMP) say("dump: tab map settled: shown screen index " + idx + (name ? " (\"" + name + "\")" : ""));
			dumpScreenStates("settled");
		});
	}
	function navButtons() {
		var root = page();
		var nav = ok(root) ? root.FindChildTraverse("CarouselNavItems") : null;
		if (!ok(nav)) return [];
		var kids = [];
		try { kids = nav.Children ? nav.Children() : []; } catch (e) { kids = []; }
		return kids;
	}
	function navName(btn) {
		var attrs = ["tooltip_text", "tooltiptext", "tooltip"], i, v = "";
		for (i = 0; i < attrs.length; i++) {
			try { v = String(btn.GetAttributeString(attrs[i], "") || ""); } catch (e) { v = ""; }
			if (v) return v;
		}
		return "";
	}
	function pressNavButton(btn, why) {
		/* FORM ORDER (18:02 boot): "Activated" threw "Event arguments could not be parsed" and SetFocus was merely
		   "accepted" — focusing is not pressing, which is why the mapping sweep's five presses changed nothing.
		   The panel's own onactivate handler is tried before SetFocus now; SetFocus stays as the last resort.
		   Form 0 keeps first priority for clients where it works. */
		var forms = [
			function () { $.DispatchEvent("Activated", btn); },
			function () { $.DispatchEvent("DispatchPanelEvent", btn, "onactivate"); },
			function () { $.DispatchEvent("Activate", btn); },
			function () { if (typeof btn.SetFocus !== "function") throw new Error("no SetFocus"); btn.SetFocus(); }
		];
		for (var i = 0; i < forms.length; i++) {
			try {
				forms[i]();
				if (DUMP) say("dump: tab press accepted form " + i + " — " + why);
				return true;
			} catch (e) {
				if (DUMP) say("dump: tab press form " + i + " threw: " + e);
			}
		}
		return false;
	}
	/* THE SHARED PRESS PATH for every synthetic nav press: save the reader's screen, guard the press so the
	   screen-pick event it fires cannot re-enter wake (forcingScreen, plus lastForceAt for the 800 ms window),
	   and log. Used by the name match, the index fallback and the mapping sweep's restore. */
	function pressNavIndex(i, btns, name, why) {
		screenState.saved = (screenState.current === null ? 0 : screenState.current);
		forcingScreen = true; lastForceAt = Date.now();
		var okPress = pressNavButton(btns[i], why);
		forcingScreen = false; lastForceAt = Date.now();
		if (okPress) say("tab: forced \"" + name + "\" screen (nav index " + i + ") — " + why);
		return okPress;
	}
	function forceScreen(name, why) {
		var btns = navButtons(), i, nm;
		for (i = 0; i < btns.length; i++) {
			nm = navName(btns[i]);
			if (DUMP) say("dump: nav button " + i + " tooltip=\"" + nm + "\"");
			if (nm && nm.toLowerCase() === String(name).toLowerCase()) {
				return pressNavIndex(i, btns, name, why);
			}
		}
		if (DUMP) say("dump: tab force: no nav button named \"" + name + "\" (" + btns.length + " buttons)");
		/* THE INDEX FALLBACK: the mapping sweep's cached answer for this screen name, learned once per page life
		   by pressing each button and reading the screen-pick event's index. Gated by DIAG_TABS — the sweep
		   presses every nav button, and on this client those presses visibly switch the owner's carousel. */
		if (!DIAG_TABS) return false;
		var want = String(name).toLowerCase();
		if (navIndexByName[want] === undefined && !navMapDone) mapNavButtons(why);
		if (navIndexByName[want] !== undefined && btns[navIndexByName[want]]) {
			say("tab force: index " + navIndexByName[want] + " shows " + name + " — pressing it (" + why + ")");
			return pressNavIndex(navIndexByName[want], btns, name, why);
		}
		// IDENTIFICATION DUMP (2026-12-18): every nav button's tooltip attributes read empty on this client, so the
		// name match above cannot fire. Dump every probed attribute of every button so the next log maps button
		// index -> screen, and forceScreen can then press by index instead of by name.
		if (DUMP) {
			for (i = 0; i < btns.length; i++) {
				var vals = [], a2;
				for (a2 = 0; a2 < ATTRS.length; a2++) {
					var v2 = "";
					try { v2 = String(btns[i].GetAttributeString(ATTRS[a2], "") || ""); } catch (e) { v2 = ""; }
					if (v2) vals.push(ATTRS[a2] + "=" + v2.slice(0, 40));
				}
				say("dump: nav button " + i + " attrs: " + (vals.length ? vals.join(" ") : "(all empty)"));
			}
		}
		if (navMapDone && navIndexByName[want] === undefined) {
			say("tab force: no index mapping for \"" + name + "\" — the sweep found no readable shown-screen signal (see the dump: tab map lines)");
		}
		return false;
	}
	function restoreScreen() {
		var btns = navButtons(), idx = screenState.saved;
		if (idx === null || idx === undefined) return;
		// screenState.saved is a SCREEN index (the event's arg); press the button the sweep learned for it, or the
		// old assumption (button index == screen index) when no mapping exists.
		var back = navButtonByScreen[idx];
		if (back === undefined) back = idx;
		if (!btns.length || !btns[back]) { if (DUMP) say("dump: tab restore: no button at index " + back); return; }
		forcingScreen = true; lastForceAt = Date.now();
		var okPress = pressNavButton(btns[back], "restore the reader's screen");
		forcingScreen = false;
		if (okPress) say("tab: restored screen index " + idx + " (nav index " + back + ")");
		screenState.saved = null;
	}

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
		/* THE TEAM VIEW ALREADY ANSWERED THIS, AND A PICK IS ONLY WORTH MAKING WHEN A ROW CAN BE NAMED. Measured on the live
		   client 2026-12-17 17:15: the scoreboard's rows are bare ("12 of 12 rows bare"), so no tooltip row can be named by
		   colour, so all twelve picks read whichever tooltip happened to be open and all twelve were dropped. And that same
		   client hands the whole team's labelled buckets over in the TEAM view of this very graph — "Troopers 13,050 |
		   Team Catch-Up 3,906 | … | Denies 111 | 27,015" (owner's tooltip, 2026-12-18) — which the type pass reads and
		   publishes as the `soulsBySource` series. So the enumeration is conditional on an identity existing at all: with
		   colours on the scoreboard it still runs and still fills `$.PS2DBoard.sources`; with none it costs nothing and says
		   so once, instead of twelve hovers that cannot name anybody. */
		if (!map.named) {
			say("sources: the scoreboard's rows carry no readable #PlayerColor on this client (" + map.bare + " of " +
				map.total + " rows bare), so the twelve picks are not attempted: the team's labelled buckets are the " +
				"soulsBySource series, read in the team view");
			onDone(null);
			return;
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

	// ============================ EVERY TYPE, READ AND HANDED OVER ONE AT A TIME ============================
	//
	// WHY A THIRD PASS, AND WHY IT IS SHAPED THIS WAY. The band needs team totals and forty columns; the souls by source
	// needs one player's buckets at the last column. Neither of those is a series, and the page draws series. So the same
	// two hovers are used for what they already answer (`band`, `sources`), and a third pass reads the *other* fifteen types
	// column by column and leaves each result on the shared board the moment it is complete — one entry per type, in the
	// table's order, so `2d_poststats.js` can hand the page one fragment per type as each lands instead of after all of them.
	//
	// THE COST IS THE PART WORTH WRITING DOWN. Tonight forty columns took ten seconds because a step waited for the whole
	// tooltip signature to change, and on a flat stretch of a curve two neighbouring columns have identical numbers: the
	// step burned its eight attempts on a read it already had (see the note in passBand). The clock is different at every
	// column, so that is what a step waits for — one frame for the hover to land and one for the tooltip to fill, which is
	// 2–3 frames a column, 40 columns ≈ 1.4 s a type. Measured in `tools/graph_types_harness.js`; the number this pass
	// prints per type is the one to compare against it.
	//
	// WHAT A SERIES IS: `{ id, label, engineId, kind, columns: [{ t, rows: [{ slot, hero, color, value }] }], total, at }`.
	// `id` is the key from GRAPH_TYPES (the page keys its tabs on it), `t` is the tooltip's own clock in seconds, `slot` is
	// the player's 0..11 slot when the scoreboard's colours can name the row's colour and -1 when they cannot (tonight they
	// cannot: "12 of 12 rows bare"), `hero` is `#HeroImage.heroid` or 0 where the client gives none, `color` is the row's
	// own `#ColorBar` colour verbatim, and `total` is the last column's two team numbers when the shape was a pair.
	//
	// AND WHAT A SERIES IS NOT. A column that answers nothing voids the type: a curve with a hole looks like data, and the
	// page draws its own "reading the game's graphs…" until the series is there. Nothing here is invented — no zero for a
	// missing row, no value for a column that did not answer, no team for a row whose identity is unknown.

	// The shared board's graph slot: the order, the series that have landed, the types that were refused and why, and the
	// clock that says the pass is over. Created on the board the moment the pass starts, so a page that asks early sees the
	// full `order` and can say "6 of 17" instead of "nothing".
	function graphsFor(match) {
		var board = boardNow(match);
		if (!board) return null;
		var graphs = board.graphs, i;
		if (!graphs || String(graphs.id) !== String(match.id)) {
			graphs = { id: String(match.id), order: [], count: GRAPH_TYPES.length, by: {}, failed: {}, at: 0 };
			board.graphs = graphs;
		}
		if (!graphs.order || !graphs.order.length) {
			graphs.order = [];
			for (i = 0; i < GRAPH_TYPES.length; i++) graphs.order.push(GRAPH_TYPES[i][0]);
		}
		return graphs;
	}

	function publishGraph(match, series) {
		var graphs = graphsFor(match);
		if (!graphs) {
			say("graphs: the board was replaced while \"" + series.id + "\" was read; that series is dropped");
			return;
		}
		graphs.by[series.id] = series;
	}

	// A TYPE THAT WAS NOT READ, AND WHY, IN ONE PLACE. The host sends nothing for it and says so once, because "no series
	// arrived" and "the series was refused" are different sentences and the page behaves the same for both.
	function failGraph(match, key, why) {
		var graphs = graphsFor(match);
		if (graphs) graphs.failed[key] = String(why || "not read");
	}
	/* WITH THE SLOW TYPE CAPTURE OFF, say so through the channel the page already reads: every type the capture
	   will not read is marked failed with the reason, so the page stops waiting for it from the game and takes
	   it from the provider/archive documents as they land (it upgrades in place). `from` is the GRAPH_TYPES index
	   to start at — 1, because soulsCollected (0) is the band pass's own series, published or failed there. */
	function failUnreadTypes(match, from, why) {
		var reason = why || "the slow graph-type capture is off — provider/archive data fills this";
		for (var t = from; t < GRAPH_TYPES.length; t++) failGraph(match, GRAPH_TYPES[t][0], reason);
	}

	// The pass is over, whatever it found. Stamped on every way out, like `graphsAt`, so a page that is still waiting can
	// stop waiting instead of sitting on "reading…" for ever.
	function graphsEnded(match) {
		var graphs = graphsFor(match);
		if (graphs) graphs.at = Date.now();
	}

	// ONE TOOLTIP = ONE COLUMN'S ROWS, in the tooltip's own order, with the player behind each colour when the scoreboard
	// can name it. A colour two players share names neither, which is `twin` and stays -1: the page then draws the row by
	// its colour and puts no player's face on it, which is the truth rather than a coin toss.
	//
	// AND THE NAME IS KEPT WHEN THE ROW HAS ONE, because on this client the named rows are the whole point: the souls by
	// source is "Troopers 13,050 | Team Catch-Up 3,906 | … | Denies 111" and the damage mitigated is "Bullet Resist 5,368 |
	// Melee Resist 2,450 | Spirit Resist 992 | Evasion 58" (owner's tooltips, 2026-12-18). A named row is a labelled
	// CATEGORY, not a player, so it is never dropped for being "unnamed" — the name travels with the row all the way into
	// the payload, where it is a dictionary entry the page prints beside the number.
	function seriesRows(tip, map) {
		var rows = [], i;
		for (i = 0; i < tip.rows.length; i++) {
			var row = tip.rows[i], colour = String(row.color || "");
			var who = colour ? map.by[colour] : null;
			rows.push({
				name: String(row.name || ""),
				slot: who && !who.twin ? who.slot : -1,
				hero: row.hero || 0,
				color: colour,
				value: row.value
			});
		}
		return rows;
	}

	// ONE SERIES HAS ONE UNIT, AND IT IS THE FIRST ROW'S — INCLUDING "no unit at all", which is a unit too (a bare count).
	// Every row of every column is compared against it afterwards, and a disagreement voids the type rather than printing a
	// number in the wrong unit: "2.33s" is seconds to two decimals and the scale is what makes 233 exact, so a series that
	// mixed "1,200" and "1.5s" could not be drawn at all.
	function unitOf(rows) {
		if (!rows || !rows.length) return null;
		return { unit: String(rows[0].unit || ""), scale: rows[0].scale || 0 };
	}

	// THREE KINDS, and the rule is the same for all of them: what a row IS, read from the rows themselves.
	//   "pair"    every column gave exactly two rows and neither carried a colour: two teams, as the band sees them;
	//   "named"   a row carried text — a labelled category ("Troopers", "Movement Slow"), which the page prints;
	//   "players" rows carrying colours: one per player, which is what this client draws for the general graphs.
	// "pair" is tested first because a two-row team tooltip names its teams ("The Amber Hand", "The Hidden King") and is
	// still a pair; "named" beats "players" because a category row is not a player however it is coloured.
	function kindOf(columns) {
		var pair = true, named = false, i, r;
		for (i = 0; i < columns.length; i++) {
			var rows = columns[i].rows || [];
			if (rows.length !== 2) pair = false;
			for (r = 0; r < rows.length; r++) {
				if (rows[r].color) pair = false;
				if (rows[r].name) named = true;
			}
		}
		if (pair) return "pair";
		return named ? "named" : "players";
	}

	// THE SERIES' TOTAL: the tooltip's own last lone number when it printed one ("… | Denies 111 | 27,015"), which is what
	// the panel itself calls the total; otherwise the two team numbers of a pair, which is the shape the band resolves. A
	// list of one or two integers, or null — the page divides by 10^scale like any other value.
	function seriesTotal(kind, columns, tipTotal) {
		if (tipTotal !== null && tipTotal !== undefined) return [tipTotal];
		if (kind !== "pair" || !columns.length) return null;
		var last = columns[columns.length - 1].rows || [];
		return last.length === 2 ? [last[0].value, last[1].value] : null;
	}

	// ONE TYPE, START TO FINISH: select it, put the graph in the TEAM view, hover every column and wait for the clock to
	// change, then answer with the series or with the reason there is none.
	//
	// WHY THE TEAM VIEW, FOR EVERY TYPE. It is the view that answers most: the general graphs still come back one row per
	// player with a colour each (that is the shape the band pass reads all forty columns of), while a per-source graph comes
	// back with the whole TEAM's labelled buckets instead of one picked player's — "Troopers 13,050 | Team Catch-Up 3,906 | …
	// | Denies 111 | 27,015" (owner's client, 2026-12-18, 32:39). In the player view the same tooltip is one player's
	// buckets and needs a player pick for each of twelve, which is work this client cannot even name a player for. So the
	// view is chosen once, for all seventeen types, and it is the one that needs no identity.
	function readOneType(match, graphs, cols, key, spec, defaultUnit, state, onDone) {
		var found = resolveType(graphs, spec), label = typeName(spec);
		if (!found) {
			say("graphs: " + key + " skipped: the dropdown does not name \"" + label + "\" and no id was ever seen for it");
			onDone(null, "unresolved");
			return;
		}
		var at = Date.now(), map = colourMapFor(match);
		// THE SEED IS THE LAST CLOCK THE PASS READ, not -1: the first column of a new type must PROVE its tooltip was
		// re-drawn, and the tooltip on screen at that instant may still be the previous type's last column.
		var read = [], faults = 0, firstFault = "", stop = false, prevTime = graphClock, unit = null, lastTotal = null, mixed = 0;
		// `stop` both abandons the type and keeps the rest of the walk free: a step that sees it hovers nothing.
		function step(index) {
			var column = cols[index];
			return {
				act: function () { if (!stop) hover(column); },
				check: function (tries) {
					if (stop) return { skip: true };
					var tip = readTip();
					if (!tip || !tip.rows.length) {
						if (tries < FRAME_TRIES) return null;
						return { bad: (tipFault || "no parsable tooltip") };
					}
					// THE CLOCK IS THE CHANGE WORTH WAITING FOR, never the values: two neighbouring columns of a flat stretch
					// carry the same numbers, and waiting for those is what made forty columns cost ten seconds.
					if (tip.time === prevTime && tries < FRAME_TRIES) return null;
					return { tip: tip };
				},
				take: function (got) {
					if (got.skip) return;
					if (got.bad) {
						faults++;
						if (!firstFault) firstFault = "column " + index + ": " + got.bad;
						// The first column answering nothing is a type this client does not draw a series for, and three
						// unanswered columns in a row is a shape this file does not read: abandoning it costs three
						// tooltips instead of forty.
						if (index === 0 || faults >= FAULT_LIMIT) stop = true;
						return;
					}
					if (got.tip.time >= 0) { prevTime = got.tip.time; graphClock = got.tip.time; }
					// ONE UNIT PER SERIES, AND EVERY ROW OF EVERY COLUMN HAS TO AGREE WITH THE FIRST ONE (see unitOf).
					var rows = seriesRows(got.tip, map), one;
					for (one = 0; one < got.tip.rows.length; one++) {
						var seen = { unit: String(got.tip.rows[one].unit || ""), scale: got.tip.rows[one].scale || 0 };
						if (!unit) unit = seen;
						else if (seen.unit !== unit.unit || seen.scale !== unit.scale) mixed++;
					}
					if (got.tip.total !== null && got.tip.total !== undefined) lastTotal = got.tip.total;
					read.push({ t: got.tip.time, rows: rows });
				}
			};
		}
		var steps = [{
			act: function () {
				chooseType(graphs, spec);          // writes only when the label differs, and records that it wrote
				asTeam(graphs, true);              // a convenience; the row count is the evidence
				changeView(graphs, true, "the graph types are read in the team view, where a source graph names its buckets");
			},
			check: function () { return true; },
			take: function () {}
		}];
		for (var c = 0; c < cols.length; c++) steps.push(step(c));
		runList(steps, state, function (allRead) {
			var took = ((Date.now() - at) / 1000).toFixed(1);
			if (state.cancelled) { onDone(null, "cancelled"); return; }
			if (!read.length) {
				say("graphs: " + key + " voided after " + faults + " column(s) in " + took + " s (" + (firstFault || "no columns") + ")");
				onDone(null, firstFault || "no columns");
				return;
			}
			if (faults) {
				say("graphs: " + key + " voided: " + faults + " of " + cols.length + " column(s) answered nothing (" + firstFault +
					"), and a curve with a hole is not data");
				onDone(null, firstFault);
				return;
			}
			if (mixed) {
				// A SERIES HAS ONE UNIT. A tooltip whose rows print two is a shape this file would have to convert, and a
				// conversion nobody asked for is a number the page prints wrong: the type is voided, not approximated.
				say("graphs: " + key + " voided: its rows print " + mixed + " number(s) in a different unit or scale from the " +
					"first one (" + unit.unit + ", " + unit.scale + " decimal place(s)), and a series has one unit");
				onDone(null, "units differ");
				return;
			}
			var kind = kindOf(read), rows = 0, i;
			for (i = 0; i < read.length; i++) if (read[i].rows.length > rows) rows = read[i].rows.length;
			// A TYPE WHOSE ROWS PRINT NOTHING KEEPS THE TABLE'S OWN UNIT ("souls", "damage", "count") — a fact about the
			// graph, not a guess about the number; a type whose rows print "s" keeps "s" and its decimals.
			var series = {
				id: key, label: label, engineId: found.id, kind: kind,
				unit: unit && unit.unit ? unit.unit : String(defaultUnit || ""),
				scale: unit ? unit.scale : 0,
				columns: read, total: seriesTotal(kind, read, lastTotal), at: Date.now()
			};
			say("graphs: " + key + " (type_" + found.id + " by " + found.how + ", \"" + label + "\") " + read.length + " of " +
				cols.length + " column(s), " + (rows === 1 ? "1 row" : rows + " rows") + " a column, " + kind + ", " +
				series.unit + (series.scale ? " to " + series.scale + " decimal(s)" : "") + ", " + took + " s");
			onDone(series, "");
		});
	}

	// THE FIFTEEN THAT ARE NOT ALREADY READ, in the table's order, one at a time. `soulsCollected` is index 0 and is the
	// band pass's own forty hovers (published there), so this starts at 1: `soulsBySource` next, then the rest.
	function passTypes(match, state, onDone) {
		var graphs = graphRoot(), cols = columns(graphs);
		graphsFor(match);   // the order, before the first type is read, so the page can say how many are coming
		if (!ok(graphs) || cols.length < 2) {
			say("the other graph types are skipped: there is no #Graphs to read");
			onDone();
			return;
		}
		var started = Date.now(), index = 1, read = 0, skipped = 0, voided = 0;
		saidOnce = {};
		tipUse = { structure: 0, text: 0 };
		function next() {
			if (state.cancelled) { onDone(); return; }
			if (index >= GRAPH_TYPES.length) {
				say("graphs: " + read + " of " + GRAPH_TYPES.length + " type(s) read" +
					(skipped ? ", " + skipped + " skipped" : "") + (voided ? ", " + voided + " voided" : "") +
					" in " + ((Date.now() - started) / 1000).toFixed(1) + " s, soulsCollected included");
				onDone();
				return;
			}
			var key = GRAPH_TYPES[index][0], spec = GRAPH_TYPES[index][1], unit = GRAPH_TYPES[index][2];
			index++;
			readOneType(match, graphs, cols, key, spec, unit, state, function (series, why) {
				if (series) { publishGraph(match, series); read++; }
				else if (why === "unresolved") { failGraph(match, key, why); skipped++; }
				else { failGraph(match, key, why); voided++; }
				next();
			});
		}
		next();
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
		/* THE PAGE ITSELF, ONCE PER PAGE SHOW, AND BEFORE ANY GRAPH DUMP — 222 `dump:` lines have been read out of the
		   console and every one of them was the graph area. The page where the numbers live has never been dumped, and it is
		   where the missing identity is: whether a scoreboard row carries its colour under an id nobody has looked for
		   (`#PlayerColor` reads empty on 12 of 12 rows, which is why the souls by source cannot name a player). Depth 8 and
		   4000 lines is the whole of it: the header, the four carousel screens, the scoreboard's two teams, the graphs, the
		   footer and the panels this mod mounts. It is claimed FIRST so a budget spent on the graph cannot hide it. */
		if (DUMP && !dumped.page) {
			dumped.page = true;
			dumpTree(matchPage, DUMP_DEPTH, 4000, "post-game page");
		}
		// THE PASS IS OVER, WHATEVER IT FOUND. `graphsAt` is stamped on every way out — including the two that read nothing —
		// because the host waits on it to know whether a re-open could carry a band yet. Without it, a page whose graph can
		// never be read would be told "not yet" forever, and the board it asked for would never be delivered.
		function over() {
			restoreScreen();   // put the reader back on the carousel screen they were on before the pass
			var done = boardNow(match);
			if (done) done.graphsAt = Date.now();
			graphsEnded(match);     // and the graph slot says the same, so a page waiting on a series stops waiting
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
		// TAB FORCING: the dropdown menu and the stock tooltip only answer on the shown carousel screen, so put the
		// native screen on Graphs before touching anything (0 of 17 types on the 04:40 boot without it). over()
		// restores the reader's screen on every way out.
		/* Screen forcing only matters for the slow type capture (off by default): the fast band scan and the
		   passBand fallback read the graph from whatever screen is shown, and every synthetic nav press is a
		   visible screen switch on this client (the 18:25 boot opened the graph window by itself). */
		if (SLOW_GRAPH_TYPES) forceScreen("Graphs", "graphs pass");
		setGraphState(state);   // from here a wake can cancel this pass; the two ways out above own nothing to cancel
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
		var known = 0, spec, i;
		for (i = 0; i < GRAPH_TYPES.length; i++) { spec = GRAPH_TYPES[i][1]; if (resolveType(graphs, spec)) known++; }
		say("reading the graphs: " + cols.length + " columns for the band, then the souls by source, then the other " +
			(GRAPH_TYPES.length - 2) + " type(s) the dropdown offers (" + known + " of " + GRAPH_TYPES.length +
			" resolve by label or by an id seen live; the rest are skipped, not guessed) (" +
			(saved ? "the dropdown says " + saved : "the dropdown does not name the graph on this client: it is identified by its own last column") + ")");
		function finish(band, sources) {
			// ONE RULE FOR THE WHOLE PASS, on every way out — a read, a failure, a wake cancelling us: the graph goes back to
			// what the reader had, and only what this pass changed is changed back.
			unhover();
			restoreGraph(graphs);
			// A wake owns the graphs now: the pass stops here, and says so, because "no band" has this as one of its reasons.
			if (state.cancelled) {
				if (graphState === state) setGraphState(null);
				dumpExit("cancelled by a wake");
				return;
			}
			if (graphState === state) setGraphState(null);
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
			graphsEnded(match);
			var slot = board.graphs || {}, sent = 0, keys = [], k;
			for (k in slot.by) if (slot.by.hasOwnProperty(k)) sent++;
			for (k in slot.failed) if (slot.failed.hasOwnProperty(k)) keys.push(k);
			say("graphs read: band " + (band ? band.length + " columns" : "unread") +
				", souls by source " + (sources ? sources.length + " players" : "unread") +
				", " + sent + " of " + GRAPH_TYPES.length + " type(s) in hand" +
				(keys.length ? ", not read: " + keys.join(", ") : ""));
			if (band && sources) {
				dumpExit("finished with band " + band.length + " columns and souls by source " + sources.length + " players");
			} else {
				dumpExit("finished with fault " + (graphFault || "none") + " (band " +
					(band ? band.length + " columns" : "unread") + ", souls by source " +
					(sources ? sources.length + " players" : "unread") + ")");
			}
		}

		/* THE BAND FIRST, FAST (see fastBandScan): when the graph already shows this match's souls in a readable
		   shape, the band is read in a handful of frames and published at once, and the slow passBand is skipped;
		   when it cannot, passBand runs exactly as before. Either way the types and sources follow, and finish()
		   stamps the board with the band the pass ends with. */
		fastBandScan(match, state, function (fastBand) {
			if (state.cancelled) { if (graphState === state) setGraphState(null); return; }
			if (fastBand) {
				if (!SLOW_GRAPH_TYPES) {
					/* The band is the whole game-capture delivery: mark the types it will not read, then end the
					   pass here — no ~3 minutes of hover-cycling. */
					failUnreadTypes(match, 1);
					finish(fastBand, null);
					return;
				}
				passTypes(match, state, function () {
					passSources(match, state, function (sources) { finish(fastBand, sources); });
				});
				return;
			}
			passBand(match, state, function (band, fault) {
				if (state.cancelled) { if (graphState === state) setGraphState(null); return; }
				// No tooltip at all is not a band-shaped fault: every column will answer the same way, so the twelve picks the
				// souls by source would make are a second and a half of hovers that cannot work. Failed *pairings* still go on
				// to the sources, because a graph that will not name its two teams can still give one player's buckets.
				if (!band && fault === "notooltip") {
					say("the other graph types are skipped too: the graph tooltip could not be read at all");
					failUnreadTypes(match, 1, "the graph tooltip could not be read at all");
					graphsEnded(match);
					finish(null, null);
					return;
				}
				if (!SLOW_GRAPH_TYPES) {
					/* The band pass ran as the fast scan's fallback; the types still come from elsewhere. */
					failUnreadTypes(match, 1);
					finish(band, null);
					return;
				}
				/* THE TYPES COME BEFORE THE PER-PLAYER SOURCES, and that order is the delivery contract: `soulsCollected` is
				   published by the band pass that has just finished, `soulsBySource` is the first type this reads, and both are
				   on the board before the twelve player picks — which now only run when a player can be named at all — cost a
				   second. The page gets the two series it draws today first, then the rest as they land. */
				passTypes(match, state, function () {
					passSources(match, state, function (sources) { finish(band, sources); });
				});
			});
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
		// Our own tab presses fire the screen-pick event too: never re-enter the whole wake from one (it would cancel
		// the pass we just started). Track the reader's screen index from the event arg when it is a number.
		if (forcingScreen) return;
		if ((cause === "screen-pick" || cause === "CitadelPostGameSelectScreenIndex") && Date.now() - lastForceAt < 800) {
			if (typeof id === "number") screenState.current = id;
			return;
		}
		if (cause === "CitadelPostGameSelectScreenIndex" && typeof id === "number") screenState.current = id;
		var text = String(id === undefined || id === null ? "" : id);
		if (/^[1-9]\d{5,19}$/.test(text)) named = text;
		lastWake = Date.now();
		// A page show: the dumps are due again, and the 400-line cap is this show's, not the session's. A session cap would
		// silence the diagnostic after two shows — which is the opposite of "a handful of times" — so each show gets its
		// own room; delete `dumpedLines = 0` if a hard session cap is wanted instead.
		dumped = { page: false, root: false, tooltip: false, canvas: false, switch: false, replay: false, switchPage: false, switchRows: false, pressed: false };
		dumpedLines = 0;
		if (watchTimer) { $.CancelScheduled(watchTimer); watchTimer = null; }
		// THE GRAPHS ARE ONE SURFACE. A wake can land in the middle of a pass — the previous match's columns are being
		// hovered while the engine says the next match is up — and two passes stepping at once would fight over the same
		// tooltip, each reading the other's column. The old pass is cancelled and its hover released; the new match starts
		// its own, which it has to anyway because a pass is per match.
		if (graphState) {
			graphState.cancelled = true;
			setGraphState(null);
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
			$.RegisterEventHandler("CitadelPostGameSelectScreenIndex", panel, function (p, a) {
				if (typeof a === "number") screenState.current = a;
				wake("screen-pick", a);
			});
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
