#!/usr/bin/env node
//
// 2D-POSTSTATS — the seventeen graph types, driven against a fake Graphs screen and the two real tooltips.
//
// WHY THIS FILE EXISTS. `payload_roundtrip.js` proves the board's `&g=` payload. This proves the second contract: a graph
// series read off the post-game screen's own tooltip and handed to the page as one `#gs=<key>:<payload>` fragment per type.
// What decides it cannot be checked by grepping the source — a tooltip row's identity is a `#ColorBar` colour, a named
// category row carries no bar at all, and a value may be "2.33s" — so the shipped reader is extracted out of
// `2d_native.js` and run against the shapes the owner's own client printed on 2026-12-18:
//
//   Crowd Control Received, 28:34 — Movement Slow 1.11s | Sleep 2.33s | Disarm 1.88s | Silence 1.30s | Stun 1.06s |
//                                   Immobilize 0.56s
//   Souls by Source, 32:39 — Troopers 13,050 (48%) | Team Catch-Up 3,906 (14%) | Objectives 2,689 (10%) |
//                            Trophy Collector 2,315 (9%) | Kill Assists 2,063 (8%) | Breakable Pickups 1,222 (5%) |
//                            Enemy Kills 927 (3%) | Urn 375 (1%) | Haunts 357 (1%) | Denies 111 (0%) | total 27,015
//   Damage Mitigated by Source, 31:50 — Bullet Resist 5,368 (61%) | Melee Resist 2,450 (28%) | Spirit Resist 992 (11%) |
//                                       Evasion 58 (1%) | total 8,868
//
// WHAT IT MEASURES. The per-column cost of the pass that reads all seventeen types, in FRAMES: this file's `Date.now()` is a
// frame clock (16.67 ms a frame, 60 fps), so the seconds in the reader's own log lines are the measurement — the numbers a
// live press will print.
//
//   node mods/2d-poststats/tools/graph_types_harness.js
//
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const READER = path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js");
const HOST = path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_poststats.js");
const readerSource = fs.readFileSync(READER, "utf8");
const hostSource = fs.readFileSync(HOST, "utf8");

// ---------- the fixtures, as the owner's client printed them ----------

const CC_RECEIVED = [
  ["Movement Slow", "1.11s"], ["Sleep", "2.33s"], ["Disarm", "1.88s"],
  ["Silence", "1.30s"], ["Stun", "1.06s"], ["Immobilize", "0.56s"]
];
const SOULS_BY_SOURCE = [
  ["Troopers", "13,050"], ["Team Catch-Up", "3,906"], ["Objectives", "2,689"], ["Trophy Collector", "2,315"],
  ["Kill Assists", "2,063"], ["Breakable Pickups", "1,222"], ["Enemy Kills", "927"], ["Urn", "375"],
  ["Haunts", "357"], ["Denies", "111"]
];
const MITIGATED = [["Bullet Resist", "5,368"], ["Melee Resist", "2,450"], ["Spirit Resist", "992"], ["Evasion", "58"]];

// ---------- the two extractors, copied from payload_roundtrip.js ----------
//
// Strings and both comment forms are understood; regular expressions are not, and every function pulled out here has
// regexes with no brace, quote or comment opener in them (the same caveat the other tool carries).

function extract(source, name) {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0, "no function " + name + "() in the source");
  let depth = 0, quote = null, comment = null;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    const c = source[i], next = source[i + 1];
    if (comment === "line") { if (c === "\n") comment = null; continue; }
    if (comment === "block") { if (c === "*" && next === "/") { comment = null; i++; } continue; }
    if (quote) { if (c === "\\") { i++; continue; } if (c === quote) quote = null; continue; }
    if (c === "/" && next === "/") { comment = "line"; i++; continue; }
    if (c === "/" && next === "*") { comment = "block"; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error("unbalanced braces in " + name + "()");
}

function extractVar(source, name) {
  const start = source.indexOf("var " + name + " =");
  assert.ok(start >= 0, "no var " + name);
  let depth = 0, quote = null, comment = null;
  for (let i = source.indexOf("=", start) + 1; i < source.length; i++) {
    const c = source[i], next = source[i + 1];
    if (comment === "line") { if (c === "\n") comment = null; continue; }
    if (comment === "block") { if (c === "*" && next === "/") { comment = null; i++; } continue; }
    if (quote) { if (c === "\\") { i++; continue; } if (c === quote) quote = null; continue; }
    if (c === "/" && next === "/") { comment = "line"; i++; continue; }
    if (c === "/" && next === "*") { comment = "block"; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === ";" && depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unterminated var " + name);
}

// ---------- fake panels, as Panorama hands one to a script ----------

function fakePanel(spec) {
  const panel = {
    id: spec.id || "",
    paneltype: spec.paneltype || "Panel",
    text: spec.text,
    visible: spec.visible === undefined ? true : spec.visible,
    style: { backgroundColor: spec.colour || "" },
    heroid: spec.heroid,
    kids: spec.children || [],
    classes: {},
    IsValid: () => true,
    Children: () => panel.kids,
    GetChildCount: () => panel.kids.length,
    GetChild: (i) => panel.kids[i] || null,
    GetParent: () => null,
    BHasClass: (name) => !!panel.classes[name],
    AddClass: (name) => { panel.classes[name] = 1; },
    RemoveClass: (name) => { delete panel.classes[name]; },
    GetAttributeString: (name, fallback) => (spec.cls !== undefined ? spec.cls : fallback),
    FindChildTraverse: (target) => findDown(panel, target)
  };
  return panel;
}

function findDown(panel, target) {
  for (const kid of panel.kids) {
    if (kid.id === target) return kid;
    const deep = findDown(kid, target);
    if (deep) return deep;
  }
  return null;
}

const label = (text) => fakePanel({ paneltype: "Label", text: text });
const bar = (colour) => fakePanel({ id: "ColorBar", colour: colour });
const hero = () => fakePanel({ id: "HeroImage" });
const clockRow = (text) => fakePanel({ children: [label(text)] });
const categoryRow = (name, value) => fakePanel({ children: [label(name), label(String(value))] });
const playerRow = (colour, value, pct) =>
  fakePanel({ children: [bar(colour), hero(), label(String(value)), label("(" + pct + "%)")] });
const totalRow = (value) => fakePanel({ children: [label(String(value))] });

// The client's own shape (§47 of docs/FINDINGS.md): a clock row under `Contents`, then one container per row.
function tooltipOf(rows, clock) {
  const contents = fakePanel({ id: "Contents", children: [clockRow(clock)].concat(rows) });
  return fakePanel({
    id: "PostGameGraphTooltip",
    children: [fakePanel({ id: "TopArrow", children: [fakePanel({ id: "LeftArrow" }), contents] })]
  });
}

const rgb = (r, g, b) => "RGB(" + r + ", " + g + ", " + b + ")";
const PALETTE = [rgb(194, 46, 46), rgb(46, 92, 194), rgb(1, 2, 3), rgb(90, 200, 120), rgb(240, 200, 60),
  rgb(160, 90, 200), rgb(20, 220, 220), rgb(230, 120, 30), rgb(120, 120, 255), rgb(200, 60, 160),
  rgb(80, 160, 80), rgb(255, 120, 120)];

// ---------- the reader, out of the shipped source, driven by a frame clock and a fake screen ----------

const READER_PARTS = [
  "TYPE_SOULS", "TYPE_SOURCES", "GRAPH_TYPES", "FAULT_LIMIT", "FRAME_TRIES", "TIP_ID", "TIP_CONTENTS", "TIP_BAR",
  "TIP_HERO", "TEAM_TOLERANCE", "SHOWN_CLASS", "kindState", "viewState", "tipFault", "tipUse", "saidOnce", "colourCache",
  "hovered", "graphClock", "pageCache", "scoreCache"
].map((name) => extractVar(readerSource, name)).concat([
  "var DUMP = false;",
  "var graphFault = ''; var lastRows = -1; var graphState = null; var graphDone = '';",
  "function ok(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }",
  "function typeOf(panel) { try { return String(panel.paneltype || '?'); } catch (e) { return '?'; } }",
  "function idOf(panel) { try { return String(panel.id === undefined || panel.id === null ? '' : panel.id); } catch (e) { return ''; } }",
  "function windowRoot() { return null; }",
  [
    "num", "valueIn", "secs", "inlineColour", "swatchColour", "barColour", "heroOf", "textsOf", "tipRow", "isRow",
    "holdsRow", "tipStructure", "tipRows", "readTip", "colourMapFor", "unitOf", "kindOf", "seriesRows", "seriesTotal",
    "typeName", "idForLabel", "labelText", "currentKind", "chooseType", "changeView", "restoreGraph", "setType", "asTeam",
    "pressSwitchPage", "resolveType", "runList", "graphsFor", "publishGraph", "failGraph", "graphsEnded", "readOneType",
    "passTypes", "graphRoot", "columns", "hover", "unhover", "hideTip"
  ].map((name) => extract(readerSource, name)).join("\n")
]).join("\n\n");

// One reader instance. `page`, `boardNow`, `tooltip`, `tipTokens`, `say` and `$` are the environment; everything else is
// the shipped code.
function loadReader(env) {
  const code = READER_PARTS.replace("function tipStructure() {\n\t\tvar tip = tooltip();", "function tipStructure() {\n\t\tvar tip = tooltip();") +
    "\nreturn { GRAPH_TYPES: GRAPH_TYPES, valueIn: valueIn, readTip: readTip, tipStructure: tipStructure, kindOf: kindOf," +
    " seriesRows: seriesRows, unitOf: unitOf, colourMapFor: colourMapFor, passTypes: passTypes," +
    " restoreGraph: restoreGraph, graphsFor: graphsFor, resolveType: resolveType, seriesTotal: seriesTotal," +
    " kindState: kindState, viewState: viewState, setClock: function (v) { graphClock = v; }," +
    " fault: function () { return tipFault; }," +
    " };";
  const make = new Function("$", "say", "tooltip", "tipTokens", "Date", "page", "boardNow", code);
  return make(env.$, env.say, env.tooltip, env.tipTokens, env.Date, env.page, env.boardNow);
}

// A frame clock: `now()` moves 16.67 ms every frame, so the seconds the reader prints are frames.
function frameClock() {
  const clock = { frames: 0 };
  clock.now = () => 1766332800000 + clock.frames * (1000 / 60);
  clock.Date = { now: clock.now };
  return clock;
}

// ---------- checks ----------

function main() {
  console.log("the value parser, against the units the owner's client prints:");
  {
    const clock = frameClock();
    const api = loadReader({
      $: { Schedule: () => 0, DispatchEvent: () => {}, Localize: (token) => token, Msg: () => {} },
      say: () => {}, tooltip: () => null, tipTokens: () => [], Date: clock.Date, page: () => null, boardNow: () => null
    });
    const cases = [
      ["13,050", 13050, 0, ""], ["3,906", 3906, 0, ""], ["27,015", 27015, 0, ""], ["8,868", 8868, 0, ""],
      ["111", 111, 0, ""], ["1 234", 1234, 0, ""],
      ["1.11s", 111, 2, "s"], ["2.33s", 233, 2, "s"], ["1.30s", 130, 2, "s"], ["0.56s", 56, 2, "s"],
      ["12.5s", 125, 1, "s"], ["1,5s", 15, 1, "s"], ["1.234,56s", 123456, 2, "s"]
    ];
    for (const [text, value, scale, unit] of cases) {
      const got = api.valueIn(text);
      assert.ok(got, "valueIn(" + JSON.stringify(text) + ") must parse");
      assert.strictEqual(got.value, value, JSON.stringify(text) + " → value " + got.value);
      assert.strictEqual(got.scale, scale, JSON.stringify(text) + " → scale " + got.scale);
      assert.strictEqual(got.unit, unit, JSON.stringify(text) + " → unit " + JSON.stringify(got.unit));
    }
    for (const text of ["Movement Slow", "Team Catch-Up", "Stun", "Bullet Resist", "(48%)", "27:51", "", "n/a"]) {
      assert.strictEqual(api.valueIn(text), null, JSON.stringify(text) + " is not a value");
    }
    assert.strictEqual(api.valueIn("2.33s").value, 233, "2.33s is 233 at scale 2 — not 2, and not 2330");
    assert.strictEqual(api.valueIn("12.5s").value, 125, "12.5s is 125 at scale 1 — not 12 and not 1250");
    console.log("  ok  13,050 and 2.33s both parse exactly, and a name is still a name");
    console.log("");
  }

  console.log("the tooltip walker, against the three shapes the client prints:");
  {
    const clock = frameClock();
    const tip = { panel: null };
    const api = loadReader({
      $: { Schedule: () => 0, DispatchEvent: () => {}, Localize: (token) => token, Msg: () => {} },
      say: () => {}, tooltip: () => tip.panel, tipTokens: () => [], Date: clock.Date, page: () => null, boardNow: () => null
    });

    // A. Crowd Control Received — named rows, values with a unit and two decimals.
    tip.panel = tooltipOf(CC_RECEIVED.map(([name, value]) => categoryRow(name, value)), "28:34");
    const cc = api.readTip();
    assert.ok(cc, "Crowd Control Received must read: " + api.fault());
    assert.strictEqual(cc.time, 28 * 60 + 34, "the clock comes from the clock row");
    assert.deepStrictEqual(cc.rows.map((r) => r.name),
      ["Movement Slow", "Sleep", "Disarm", "Silence", "Stun", "Immobilize"], "every category keeps its name");
    assert.deepStrictEqual(cc.rows.map((r) => r.value), [111, 233, 188, 130, 106, 56],
      "and its value, scaled: 2.33s is 233 at scale 2");
    assert.deepStrictEqual(cc.rows.map((r) => r.unit), ["s", "s", "s", "s", "s", "s"]);
    assert.deepStrictEqual(cc.rows.map((r) => r.scale), [2, 2, 2, 2, 2, 2]);
    assert.strictEqual(api.kindOf([{ t: cc.time, rows: api.seriesRows(cc, { by: {} }) }]), "named",
      "a series of named categories is `named`, never `players`");
    console.log("  ok  fixture A: 6 named rows, \"2.33s\" → 233 at scale 2, kind named");

    // B. Souls by Source — ten named rows and the total the panel prints under them.
    tip.panel = tooltipOf(SOULS_BY_SOURCE.map(([name, value]) => categoryRow(name, value)).concat([totalRow("27,015")]),
      "32:39");
    const souls = api.readTip();
    assert.ok(souls, "Souls by Source must read: " + api.fault());
    assert.strictEqual(souls.rows.length, 10, "ten named rows");
    assert.strictEqual(souls.rows[0].name, "Troopers");
    assert.strictEqual(souls.rows[0].value, 13050);
    assert.strictEqual(souls.rows[9].name, "Denies");
    assert.strictEqual(souls.rows[9].value, 111);
    assert.strictEqual(souls.total, 27015, "the lone number under the rows is the total, not a row");
    console.log("  ok  fixture B: 10 named rows and the 27,015 total, separated");

    // C. Damage Mitigated by Source — the same shape, four rows.
    tip.panel = tooltipOf(MITIGATED.map(([name, value]) => categoryRow(name, value)).concat([totalRow("8,868")]), "31:50");
    const mit = api.readTip();
    assert.strictEqual(mit.rows.length, 4);
    assert.deepStrictEqual(mit.rows.map((r) => r.value), [5368, 2450, 992, 58]);
    assert.strictEqual(mit.total, 8868);
    console.log("  ok  damage mitigated: Bullet/Melee/Spirit/Evasion and its 8,868 total");

    // D. The player rows the band reads must still be rows, and a row with no number must still refuse the tooltip.
    tip.panel = tooltipOf([playerRow(PALETTE[0], "75,378", 10), playerRow(PALETTE[1], "74,531", 10),
      playerRow(PALETTE[2], "50,195", 7)], "52:44");
    const players = api.readTip();
    assert.deepStrictEqual(players.rows.map((r) => r.color), [PALETTE[0], PALETTE[1], PALETTE[2]]);
    assert.deepStrictEqual(players.rows.map((r) => r.value), [75378, 74531, 50195]);
    assert.deepStrictEqual(players.rows.map((r) => r.name), ["", "", ""], "a player row still names nobody");
    tip.panel = tooltipOf([categoryRow("Broken", "n/a")], "05:00");
    assert.strictEqual(api.readTip(), null, "a row whose texts resolve to no number still voids the tooltip");
    console.log("  ok  player rows unchanged, an unnumbered row still refuses the tooltip");
    console.log("");
  }

  // ---------- the pass, against a fake Graphs screen ----------

  console.log("the pass over the seventeen types, forty columns each:");
  const COLUMNS = 40;
  const clock = frameClock();
  const said = [];

  // The dropdown offers sixteen of the seventeen (Souls Collected is the band pass's own read). "Permanent Buffs" is left
  // OUT on purpose — no label and no id seen live — so the skip path is exercised, not assumed.
  const MENU = [
    ["type_0", "Souls Collected", "soulsCollected"], ["type_4", "Souls by Source", "soulsBySource"],
    ["type_3", "Souls per Minute", "soulsPerMinute"], ["type_1", "Kills", "kills"], ["type_2", "Deaths", "deaths"],
    ["type_6", "Healing", "healing"], ["type_15", "Lane Stats", "laneStats"],
    ["type_5", "Damage Breakdown", "damageBreakdown"], ["type_7", "Damage Dealt by Type", "damageDealtByType"],
    ["type_8", "Healing by Type", "healingByType"], ["type_9", "Regen by Type", "regenByType"],
    ["type_10", "Damage to Players", "damageToPlayers"], ["type_11", "Damage from Players", "damageFromPlayers"],
    ["type_12", "Damage Mitigated by Source", "damageMitigatedBySource"],
    ["type_13", "Crowd Control Dealt", "crowdControlDealt"], ["type_14", "Crowd Control Received", "crowdControlReceived"]
  ].map(([id, text, key]) => ({ id: id, text: text, key: key }));

  const menu = fakePanel({ children: MENU.map((one) => fakePanel({ id: one.id, paneltype: "Label", text: one.text })) });
  const dropdown = fakePanel({ id: "TypeDropDown", paneltype: "Label", text: "Kills" });   // the reader's own type
  dropdown.AccessDropDownMenu = () => menu;
  const state = { chosen: MENU.find((one) => one.key === "kills"), team: 0, pressed: 0 };
  dropdown.SetSelected = (id) => {
    const found = MENU.find((one) => one.id === id);
    if (!found) throw new Error("no option " + id);
    state.chosen = found;
    dropdown.text = found.text;      // what the dropdown SHOWS is what `currentKind` reads
  };
  const canvas = fakePanel({ id: "Graph",
    children: new Array(COLUMNS).fill(0).map((_, i) => fakePanel({ id: "Column" + i })) });
  const switchPage = fakePanel({ id: "SwitchPage" });
  const graphs = fakePanel({ id: "Graphs", children: [dropdown, canvas, switchPage] });
  const pagePanel = fakePanel({ id: "PostGameNew", paneltype: "CitadelPostGameNew", children: [graphs] });

  // The tooltip, built from (type, column): the clock changes with the column, the values are running totals, and a player
  // on zero is left out of the tooltip entirely — the client's own behaviour (§46).
  const secondsOf = (index) => Math.round((index + 1) * (52 * 60 + 44) / COLUMNS);
  const clockText = (seconds) => Math.floor(seconds / 60) + ":" +
    (seconds % 60 < 10 ? "0" + (seconds % 60) : String(seconds % 60));
  const by = (total, index) => Math.round(total * (index + 1) / COLUMNS);
  const TOTALS = {
    soulsCollected: 240000, soulsPerMinute: 1200, kills: 60, deaths: 40, healing: 30000, laneStats: 100,
    damageBreakdown: 90000, damageDealtByType: 70000, healingByType: 20000, damageToPlayers: 120000,
    damageFromPlayers: 130000, crowdControlDealt: 1200, soulsBySource: 27015, damageMitigatedBySource: 8868
  };

  function buildTip(key, index) {
    let rows;
    if (key === "soulsBySource") {
      rows = SOULS_BY_SOURCE.map(([name], i) => categoryRow(name,
        String(by([13050, 3906, 2689, 2315, 2063, 1222, 927, 375, 357, 111][i], index))
          .replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
      rows.push(totalRow(String(by(27015, index)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
    } else if (key === "damageMitigatedBySource") {
      rows = MITIGATED.map(([name], i) => categoryRow(name,
        String(by([5368, 2450, 992, 58][i], index)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
      rows.push(totalRow(String(by(8868, index)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
    } else if (key === "crowdControlReceived" || key === "crowdControlDealt") {
      rows = CC_RECEIVED.map(([name], i) => categoryRow(name,
        (Math.round((56 + i * 70) * (index + 1) / COLUMNS) / 100).toFixed(2) + "s"));
    } else if (key === "regenByType") {
      // A TYPE WHOSE ROWS PRINT TWO UNITS. The pass must void it: a series has one unit, and a conversion nobody asked for
      // would print a number wrong.
      rows = [categoryRow("Bullet", index < 20 ? "1,200" : "1.5s"), categoryRow("Melee", "900")];
    } else {
      rows = PALETTE.map((colour, slot) => ({ colour: colour, value: by(TOTALS[key] * (12 - slot) / 12, index) }))
        .filter((row) => row.value > 0)
        .map((row) => playerRow(row.colour, String(row.value).replace(/\B(?=(\d{3})+(?!\d))/g, ","), 10));
    }
    return tooltipOf(rows, clockText(secondsOf(index)));
  }

  let tipPanel = buildTip("kills", COLUMNS - 1);   // a tooltip is already up: the band pass left one there
  // HOW MANY FRAMES THE TOOLTIP TAKES TO FILL after a hover. The engine's own note is "a frame or two"; one is the case
  // every other measurement in this project has seen, and two is the pessimistic ceiling — run with HARNESS_LAG=2 for it.
  const TIP_LAG = Number(process.env.HARNESS_LAG || 1);
  let pendingHover = null;
  let hoverWait = 0;
  const queued = [];

  const $ = {
    Schedule: (seconds, fn) => { queued.push(fn); return queued.length; },
    CancelScheduled: () => {},
    Msg: () => {},
    Localize: (token) => token,
    GetContextPanel: () => pagePanel,
    RegisterForUnhandledEvent: () => {},
    DispatchEvent: (event, panel, what) => {
      if (event === "DispatchPanelEvent" && what === "onmouseover") { pendingHover = panel; hoverWait = TIP_LAG - 1; }
      if (event === "CitadelGraphShowAsTeam") state.team = what;
      if (event === "Activated" || event === "Activate") state.pressed++;
    }
  };

  const board = { id: "155574694", at: clock.now(), graphs: undefined };
  const api = loadReader({
    $: $, say: (line) => said.push(String(line)), tooltip: () => tipPanel, tipTokens: () => [],
    Date: clock.Date, page: () => pagePanel, boardNow: (match) => (String(board.id) === String(match.id) ? board : null)
  });

  const match = {
    id: "155574694",
    teams: [
      { rows: PALETTE.slice(0, 6).map((_, i) => ({ colour: PALETTE[i], personaname: "p" + i })), totals: { stats: { souls: 240000 } } },
      { rows: PALETTE.slice(6).map((_, i) => ({ colour: PALETTE[i + 6], personaname: "q" + i })), totals: { stats: { souls: 200000 } } }
    ]
  };

  // One frame: whatever was scheduled runs, and a hover made in the frame before is what the tooltip now shows.
  function step() {
    clock.frames++;
    const batch = queued.splice(0, queued.length);
    if (pendingHover) {
      if (hoverWait <= 0) {
        tipPanel = buildTip(state.chosen.key, Number(String(pendingHover.id).replace("Column", "")));
        pendingHover = null;
        hoverWait = 0;
      } else hoverWait--;
    }
    for (const fn of batch) fn();
  }

  // THE BAND PASS RUNS FIRST IN THE REAL FILE, and it is what leaves `graphClock` behind: the last column it read. Without
  // that seed the tooltip already on screen could be mistaken for the first column of the first type — which is exactly
  // what a two-frame tooltip lag exposed here, so the harness seeds it the way `passBand` does.
  api.setClock(secondsOf(COLUMNS - 1));

  const startedAt = clock.frames;
  const order = [];
  api.passTypes(match, { cancelled: false }, () => {});
  let guard = 0;
  while (queued.length && guard++ < 400000) {
    step();
    if (!board.graphs) continue;
    for (const key of Object.keys(board.graphs.by)) if (!order.includes(key)) order.push(key);
  }
  const spentFrames = clock.frames - startedAt;
  const slot = board.graphs;

  // WHAT WAS READ, AND WHAT WAS NOT.
  assert.ok(order.includes("soulsBySource"), "soulsBySource must be read: " + JSON.stringify(slot.failed));
  assert.ok(order.includes("crowdControlReceived"), "the crowd control types must be read");
  assert.strictEqual(order[0], "soulsBySource", "soulsBySource is the first series this pass publishes");
  assert.strictEqual(slot.order[0], "soulsCollected", "the order the page is told starts with the band's own type");
  assert.strictEqual(slot.order[1], "soulsBySource", "and soulsBySource is second, as the contract says");
  assert.strictEqual(slot.failed.permanentBuffs !== undefined, true,
    "a type the menu does not name and no id was seen for is SKIPPED and recorded");
  assert.strictEqual(slot.by.permanentBuffs, undefined, "and nothing is published for it");
  assert.ok(slot.failed.regenByType !== undefined, "a type whose rows print two units is voided, not approximated");
  assert.strictEqual(slot.at, 0, "passTypes does not stamp the end of the pass: readGraphs does, after the sources");

  const souls = slot.by.soulsBySource;
  assert.strictEqual(souls.kind, "named");
  assert.strictEqual(souls.unit, "souls");
  assert.strictEqual(souls.scale, 0);
  assert.strictEqual(souls.columns.length, COLUMNS, "every column was read");
  assert.strictEqual(souls.columns[0].rows.length, 10, "ten named rows");
  assert.strictEqual(souls.total[souls.total.length - 1], 27015, "the last column's own total");
  assert.strictEqual(souls.columns[0].rows[0].name, "Troopers");
  assert.strictEqual(souls.columns[COLUMNS - 1].rows[0].value, 13050);

  const cc = slot.by.crowdControlReceived;
  assert.strictEqual(cc.kind, "named");
  assert.strictEqual(cc.unit, "s");
  assert.strictEqual(cc.scale, 2);
  // The fake prints "Sleep" as (56 + 70) hundredths at the last column, i.e. "1.26s", which must arrive as 126 at scale 2.
  assert.strictEqual(cc.columns[COLUMNS - 1].rows[1].value, 126, "\"1.26s\" keeps both decimals: 126 at scale 2");
  assert.strictEqual(cc.columns[0].rows[1].value, Math.round(126 / COLUMNS), "and the first column is its own hundredths");

  const kills = slot.by.kills;
  assert.strictEqual(kills.kind, "players", "the general graphs are one row per player, by colour");
  assert.strictEqual(kills.unit, "count");
  assert.ok(kills.columns[0].rows.length < 12, "a player on zero is left out of the first column: " +
    kills.columns[0].rows.length + " rows");
  assert.strictEqual(kills.columns[COLUMNS - 1].rows.length, 12, "and every player is back at the last");
  assert.strictEqual(kills.columns[0].rows[0].slot, 0, "the colour names the slot, because this scoreboard has colours");
  assert.ok(kills.columns[0].rows[0].color, "and the row carries its own colour");

  const perColumn = spentFrames / (order.length * COLUMNS);
  assert.ok(perColumn < 3, "a column must cost under three frames, not the eight of the old full-signature wait: " +
    perColumn.toFixed(2));

  console.log("  ok  " + order.length + " of " + (api.GRAPH_TYPES.length - 1) + " type(s) published in the pass, " +
    "1 skipped (no label, no id), 1 voided (two units in one tooltip)");
  console.log("  ok  named series keep their names and totals; seconds keep both decimals; player rows keep their colours");
  console.log("  ok  " + spentFrames + " frames for " + (order.length * COLUMNS) + " columns = " +
    perColumn.toFixed(2) + " frames a column (" + (perColumn * (1000 / 60)).toFixed(0) + " ms at 60 fps, " +
    (spentFrames / 60).toFixed(1) + " s for the pass, with the tooltip filling " + TIP_LAG + " frame(s) after a hover)");

  // THE READER'S OWN LINES ARE THE REPORT, and its clock is this harness's frame clock.
  console.log("");
  console.log("the reader's own per-type lines:");
  for (const line of said.filter((one) => /^graphs: /.test(one) && !/skipped: the dropdown/.test(one))) {
    console.log("  " + line);
  }

  // AND THE LOG LINE A LIVE PRESS PRINTS FOR THE SKIP.
  const skipped = said.filter((one) => /skipped: the dropdown does not name/.test(one));
  assert.strictEqual(skipped.length, 1, "exactly one skip, said in exactly one line: " + JSON.stringify(skipped));
  console.log("  " + skipped[0]);

  // PUT BACK WHAT THE PASS CHANGED. `readGraphs` records the reader's own label before anything is touched, and
  // `restoreGraph` puts back exactly that; here the label is recorded by hand, because the harness starts at passTypes.
  api.kindState.saved = "Kills";
  state.team = 0;
  api.restoreGraph(graphs);
  assert.strictEqual(dropdown.text, "Kills", "the reader's own graph type comes back");
  console.log("");
  console.log("  ok  restoreGraph put \"Kills\" back");
  console.log("");

  // ---------- the fragment, and an independent decoder ----------

  console.log("the fragment contract, encoded by the shipped host encoder and decoded from the specification:");
  const hostEncoder = new Function(["nameField", "pad2", "colourField", "num", "graphPayload"]
    .map((name) => extract(hostSource, name)).join("\n\n") + "\nreturn { graphPayload: graphPayload };")();

  // The decoder knows the fourteen fields and nothing else — the discipline payload_roundtrip.js keeps for v3.
  function decodeGraph(encoded) {
    const fields = encoded.split("~");
    assert.strictEqual(fields.length, 14, "a v2 graph payload has fourteen fields, this has " + fields.length);
    assert.strictEqual(encoded.length, Number(fields[13]), "len says " + fields[13] + " and it is " + encoded.length);
    assert.strictEqual(fields[0], "2", "the version is the literal 2");
    assert.strictEqual(encoded.indexOf(","), -1, "no comma is ever emitted");
    const name = (value) => decodeURIComponent(value.split("%7E").join("~").split("%21").join("!").split("%2E").join("."));
    const list = (value) => (value === "" ? [] : value.split("!"));
    const dotted = (value, what) => (value === "" ? [] : value.split(".").map((one) => {
      assert.ok(/^-?\d+$/.test(one), what + " is dot-joined integers, got " + JSON.stringify(one));
      return Number(one);
    }));
    const times = dotted(fields[10], "times");
    const names = list(fields[7]).map(name);
    const colours = list(fields[8]);
    const keys = list(fields[9]).map((one) => {
      const parts = one.split(".");
      assert.strictEqual(parts.length, 4, "a row-key is ri.slot.hero.ci: " + JSON.stringify(one));
      return { name: Number(parts[0]), slot: Number(parts[1]), hero: Number(parts[2]), colour: Number(parts[3]) };
    });
    const series = list(fields[11]).map((one) => (one === "" ? [] : one.split(".")));
    assert.strictEqual(series.length, keys.length, "one value list per row-key");
    for (const colour of colours) assert.ok(/^[0-9A-F]{6}$/.test(colour), "a colour is six hex digits");
    for (const one of keys) {
      if (one.name) assert.ok(one.name <= names.length, "a name index points into the dictionary");
      if (one.colour) assert.ok(one.colour <= colours.length, "a colour index points into the dictionary");
    }
    return {
      key: fields[1], engineId: Number(fields[2]), label: name(fields[3]), kind: fields[4], unit: fields[5],
      scale: Number(fields[6]), names: names, colours: colours, keys: keys, times: times, series: series,
      total: dotted(fields[12], "total"),
      at: (r, c) => (series[r][c] === "" || series[r][c] === undefined ? null : Number(series[r][c]))
    };
  }

  for (const key of order) {
    const series = slot.by[key];
    const payload = hostEncoder.graphPayload(series);
    assert.ok(payload, key + " must encode");
    const fragment = "#gs=" + key + ":" + payload;
    assert.ok(fragment.indexOf("#gs=" + key + ":2~" + key + "~") === 0, "the fragment starts " + fragment.slice(0, 40));
    // The FRAGMENT is `#gs=<key>:<payload>` and goes into the URL as it stands ("#" delimits it, ":" is legal in one). What
    // the page has to do is written on the contract: ONE `decodeURIComponent` of the payload, then split by "~" "!" ".". So
    // decoding and re-encoding must be the exact inverse of each other, which is what this checks.
    assert.strictEqual(encodeURIComponent(decodeURIComponent(payload)), payload,
      key + ": one decodeURIComponent reverses the payload exactly");
    assert.strictEqual(payload.indexOf(","), -1, key + ": no comma is ever emitted");
    const got = decodeGraph(payload);
    assert.strictEqual(got.key, key);
    assert.strictEqual(got.label, series.label, "the label survives escaping");
    assert.strictEqual(got.kind, series.kind);
    assert.strictEqual(got.unit, series.unit);
    assert.strictEqual(got.scale, series.scale);
    assert.deepStrictEqual(got.times, series.columns.map((column) => Math.round(column.t)),
      key + ": the column times, in column order");
    for (let c = 0; c < series.columns.length; c++) {
      const rows = series.columns[c].rows;
      for (let r = 0; r < got.keys.length; r++) {
        const one = got.keys[r];
        const expected = rows.find((row) => (row.name || "") === (one.name ? got.names[one.name - 1] : "") &&
          (row.slot === undefined ? -1 : row.slot) === one.slot && (row.hero || 0) === one.hero) || null;
        assert.strictEqual(got.at(r, c), expected ? Math.round(expected.value) : null,
          key + " column " + c + " row-key " + r + " round-trips");
      }
    }
  }
  console.log("  ok  " + order.length + " series encode, decode and round-trip row by row, column by column");

  // The worked example the contract comment quotes, re-encoded from fixture B alone (one column, total 27 015).
  const example = hostEncoder.graphPayload({
    id: "soulsBySource", label: "Souls by Source", engineId: 4, kind: "named", unit: "souls", scale: 0,
    columns: [{ t: 1959, rows: SOULS_BY_SOURCE.map(([name, value]) => ({
      name: name, slot: -1, hero: 0, color: "", value: Number(value.replace(/,/g, "")) })) }],
    total: [27015]
  });
  assert.strictEqual(Number(example.split("~")[13]), example.length, "the quoted example's length field is right");
  assert.strictEqual(example.length, 327, "the example in the contract comment is 327 characters");
  console.log("");
  console.log("the worked example in the contract comment, re-encoded from fixture B:");
  console.log("  #gs=soulsBySource:" + example);
  console.log("  (" + example.length + " characters, len field " + example.split("~")[13] + ")");
  console.log("");
  console.log("all checks passed.");
}

main();
