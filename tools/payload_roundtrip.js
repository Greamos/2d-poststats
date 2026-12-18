#!/usr/bin/env node
// 2D-POSTSTATS — the `&g=` v4 payload, encoded by the shipped encoder and decoded by an independent decoder.
//
// WHY THIS FILE EXISTS. The page's decoder is being written against the spec in parallel with the encoder, so the one
// thing worth proving is that the spec as written is enough: take a `$.PS2DBoard` shaped like the real one, encode it
// with the *shipped* `boardPayload()` — read out of `2d_poststats.js`, never copied here, so it cannot drift — and decode
// the result with a decoder that knows nothing but the spec. If the two disagree, the format is not what the page team
// was told.
//
// WHAT IT PRINTS. The raw and percent-encoded length for a full payload, for a board-only payload (no band, no souls by
// source) and for a board whose player names carry the three separators, plus the v1 shape over the same data so the
// saving the separators buy is visible as a number and not as a claim.
//
//   node mods/2d-poststats/tools/payload_roundtrip.js
//   node mods/2d-poststats/tools/payload_roundtrip.js --metadata path/to/metadata.json
//
// The second form builds the board out of a real match's document (`https://2d-poststats.fly.dev/match/<id>/metadata.json`
// or the trimmed fixture in `tools/fixtures/`), so the rows are a real match's rows rather than invented ones.
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const SOURCE = path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_poststats.js");

// ---------- the encoder, out of the shipped source ----------

// Pulls one top-level `function name(...) { ... }` out of the file by brace matching. It understands "- and '-strings
// and both comment forms, and NOT regular expressions: the four functions below use regexes (/~/g, /!/g, /\./g,
// /^type_/) whose bodies contain no brace, quote or comment opener, so the count stays right. A rewrite that puts a
// brace or a quote inside a regex in one of them must teach this function about regexes first, or it will cut the
// function short and the test will fail loudly rather than quietly test nothing.
function extract(source, name) {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0, "2d_poststats.js has no function " + name + "()");
  let depth = 0;
  let quote = null;
  let comment = null;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    if (comment === "line") { if (c === "\n") comment = null; continue; }
    if (comment === "block") { if (c === "*" && next === "/") { comment = null; i++; } continue; }
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && next === "/") { comment = "line"; i++; continue; }
    if (c === "/" && next === "*") { comment = "block"; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced braces in " + name + "()");
}

// Pulls `var name = …;` out of the file, brace- and string-aware, so a declaration spread over several lines (the host's
// `st`) comes back whole. Same regular-expression caveat as extract() above.
function extractVar(source, name) {
  const start = source.indexOf("var " + name + " =");
  assert.ok(start >= 0, "2d_poststats.js has no var " + name);
  let depth = 0, quote = null, comment = null;
  for (let i = source.indexOf("=", start) + 1; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    if (comment === "line") { if (c === "\n") comment = null; continue; }
    if (comment === "block") { if (c === "*" && next === "/") { comment = null; i++; } continue; }
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && next === "/") { comment = "line"; i++; continue; }
    if (c === "/" && next === "*") { comment = "block"; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === ";" && depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unterminated var " + name + "()");
}

// THE HOST'S DELIVERY, DRIVEN FOR REAL. `ask`, `deliveryFor`, `deliveryReady`, `deliverNow`, `watchDelivery` and the two
// request wrappers are pulled out of `2d_poststats.js` and run against stubs for the four engine things they touch
// (`$`, `log`, `open`, `ok`, `ui`) — so what is exercised below is the shipped branching, not a description of it. The
// only stub that matters is `open`, which records the call instead of navigating.
function loadHost(file, board) {
  const source = fs.readFileSync(file, "utf8");
  const code = [
    extractVar(source, "DELIVERY_POLL"), extractVar(source, "DELIVERY_TRIES"), extractVar(source, "GRAPH_WAIT_MS"),
    extractVar(source, "WANT_BOARD"), extractVar(source, "WANT_BAND"), extractVar(source, "AUTO_SRC"),
    extractVar(source, "st"),
    "bucketNames", "nameField", "boardPayload", "num", "itemsField", "bandField", "sourcesField", "sourcesHeadField",
    "boardId", "graphsSettled", "deliveryFor", "deliveryReady", "deliverNow", "sendFragment", "watchDelivery",
    "askBoard", "askBand", "ask"
  ].map((one) => (one.startsWith("var ") ? one : extract(source, one))).join("\n\n");

  const make = new Function("$", "log", "open", "ok", "ui", "Date",
    code + "\nreturn { askBoard: askBoard, askBand: askBand, st: st, tick: watchDelivery };");
  const stub = {
    boards: board,
    logs: [],
    opens: [],
    urls: [],
    queue: [],
    clock: 1766332800000
  };
  const api = make(
    { get PS2DBoard() { return stub.boards.current; }, Schedule: (seconds, fn) => stub.queue.push(fn) },
    (line) => stub.logs.push(line),
    (...args) => stub.opens.push(args),
    () => true,
    { page: { SetURL: (url) => stub.urls.push(String(url)) } },
    { now: () => (stub.clock += 1000) }   // every look advances a second, so the graph wait can expire
  );
  api.stub = stub;
  return api;
}

function loadEncoder(file) {
  const source = fs.readFileSync(file, "utf8");
  const code = ["bucketNames", "nameField", "boardPayload", "num", "itemsField", "bandField", "sourcesField", "sourcesHeadField"]
    .map((name) => extract(source, name)).join("\n\n");
  // The shipped encoder reads `$.PS2DBoard` and nothing else from the engine, so a plain object is a faithful `$` here.
  const make = new Function("$", code + "\nreturn { boardPayload: boardPayload };");
  return {
    // The version the shipped source writes. Asserted so this test cannot silently exercise a v1 file.
    version: /\[\s*\n?\s*"(\d+)",\s*\n?\s*num\(mi\.match_id/.exec(source),
    encode: (board, id) => make({ PS2DBoard: board }).boardPayload(id)
  };
}

// ---------- the decoder, from the spec and from nothing else ----------

// THE CONTRACT, as the page team was given it:
//   fields joined by "~", items inside a field by ".", rows by "!"
//   version, match_id, duration_s, winning_team, score0, score1, at, rows, band, sources, len
//   rows:    "slot.account.hero.net_worth.kills.deaths.assists.player_damage.objective_damage.player_healing.mvp_rank.items.name"
//            (v4: items — comma-joined ids or image stems, empty when none — sits between mvp_rank and the name)
//   band:    the team-0 soul lead per graph column, signed, "."-joined, any count
//   sources: "slot.b.b.b…" per player, "!"-joined, any count of buckets
//   len:     the payload's own length in characters, last
function decode(encoded) {
  const payload = decodeURIComponent(encoded);
  const fields = payload.split("~");
  assert.strictEqual(fields.length, 12, "a v3 payload has twelve fields, this has " + fields.length);
  assert.strictEqual(fields[0], "4", "the first field is the version, and it must be the literal 4");

  const blank = (value) => value === "";
  const numbers = (value, what) => {
    assert.ok(/^-?\d+(\.-?\d+)*$/.test(value), what + " is a dot-joined list of integers: " + JSON.stringify(value));
    return value.split(".").map(Number);
  };
  // A name is percent-encoded, then "~" "!" "." are escaped by hand, so undoing those three hands the rest back to
  // decodeURIComponent exactly as it was written.
  const name = (value) => decodeURIComponent(value.replace(/%7E/g, "~").replace(/%21/g, "!").replace(/%2E/g, "."));

  const rows = fields[7] === "" ? [] : fields[7].split("!").map((row) => {
    const parts = row.split(".");
    assert.strictEqual(parts.length, 13, "a v4 row is eleven numbers, the items, and a name: " + JSON.stringify(row));
    const numbersOnly = parts.slice(0, 11);
    numbersOnly.forEach((value, i) => assert.ok(/^-?\d+$/.test(value), "row part " + i + " is an integer: " + JSON.stringify(value)));
    assert.ok(/^$|^[0-9a-z_,]+$/i.test(parts[11]), "items is empty or comma-joined ids/stems: " + JSON.stringify(parts[11]));
    return {
      slot: Number(parts[0]), account: Number(parts[1]), hero: Number(parts[2]), net_worth: Number(parts[3]),
      kills: Number(parts[4]), deaths: Number(parts[5]), assists: Number(parts[6]), player_damage: Number(parts[7]),
      objective_damage: Number(parts[8]), player_healing: Number(parts[9]), mvp_rank: Number(parts[10]),
      items: parts[11],
      name: name(parts[12])
    };
  });

  // The bucket dictionary: one list of names for the match, and every player's numbers aligned to it. An empty element
  // is a bucket that player does not have — not a zero, and not a shorter list.
  const head = blank(fields[10]) ? [] : fields[10].split(".").map(name);

  return {
    version: fields[0],
    match_id: fields[1],
    duration_s: fields[2],
    winning_team: fields[3],
    score0: fields[4],
    score1: fields[5],
    at: fields[6],
    rows: rows,
    // v4: partial bands are legal — an empty element is a column that did not read (null), never a 0.
    band: blank(fields[8]) ? [] : fields[8].split(".").map((value) => {
      if (value === "") return null;
      assert.ok(/^-?\d+$/.test(value), "a band column is an integer or empty: " + JSON.stringify(fields[8]));
      return Number(value);
    }),
    sources: blank(fields[9]) ? [] : fields[9].split("!").map((entry) => {
      const parts = entry.split(".");
      assert.ok(parts.length >= 2, "a souls-by-source entry is a slot and at least one bucket: " + JSON.stringify(entry));
      assert.ok(/^\d+$/.test(parts[0]), "an entry starts with its slot: " + JSON.stringify(entry));
      const values = parts.slice(1).map((value) => {
        if (value === "") return null;                       // this player has no such bucket
        assert.ok(/^-?\d+$/.test(value), "a bucket is an integer or empty: " + JSON.stringify(entry));
        return Number(value);
      });
      return { slot: Number(parts[0]), values: values };
    }),
    sourcesHead: head,
    len: Number(fields[11]),
    payload: payload,
    // The check the length field exists for: a URL truncated anywhere falls short of what the payload claims.
    lengthOk: payload.length === Number(fields[11])
  };
}

// ---------- fixtures ----------

function player(slot, team, extra) {
  return Object.assign({
    player_slot: slot, team: team, account_id: 100000000 + slot, hero_id: 1 + slot,
    net_worth: 20000 + slot * 4321, kills: slot, deaths: 12 - slot, assists: slot * 2,
    player_damage: 30000 + slot * 733, objective_damage: 1500 + slot * 211,
    player_healing: 900 + slot * 97, mvp_rank: slot % 4, personaname: "player" + slot
  }, extra || {});
}

// A `$.PS2DBoard` as `2d_native.js` leaves it: the id it was read for, the clock it was read at, the document, and — from
// the second pass — the band and the souls by source.
function board(over) {
  const players = [];
  for (let slot = 0; slot < 12; slot++) players.push(player(slot, slot < 6 ? 0 : 1));
  // v4 items: empty, numeric ids, and image stems all exercised (stems are what current clients expose).
  players.forEach((p, slot) => {
    p.items = slot % 3 === 0 ? "" : slot % 3 === 1 ? "1764146857,3862866912" : "spirit_shredder_bullets,infuser";
  });
  return Object.assign({
    id: "155574694",
    at: 1766332800000,
    doc: {
      match_info: {
        match_id: 155574694, duration_s: 3074, winning_team: 0, team_score: [42, 31], players: players
      },
      _capture: { source: "2d_native.js", at: 1766332800000, players: 12 },
      timeline: []
    },
    band: [],
    sources: []
  }, over || {});
}

// The band as the souls graph gives it: one team-0 lead per column, both signs.
function band(count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(Math.round(1800 * Math.sin(i / 5)) - (i % 3 === 0 ? 700 : 0));
  return out;
}

// Souls by source as the stock panel lists them — the nine names a real match showed (2026-12-17 02:54), each player with
// the subset the panel gave him: "Urn" and "Trophy Collector" are intermittent, and one player is missing "Denies" so the
// alignment is exercised rather than assumed.
const BUCKETS = ["Troopers", "Kill Assists", "Enemy Kills", "Objectives", "Team Catch-Up", "Haunts", "Urn",
  "Breakable Pickups", "Denies"];

function sources(players) {
  const out = [];
  for (let i = 0; i < players; i++) {
    const rows = [];
    BUCKETS.forEach((name, b) => {
      if ((name === "Urn" || name === "Trophy Collector") && i % 4 !== 1) return;
      if (name === "Denies" && i === 3) return;
      rows.push({ name: name, value: 13184 - i * 100 - b * 90 });
    });
    out.push({ slot: i, rows: rows });
  }
  return out;
}

// The v1 shape over the same data, for the length comparison only: fields joined by "~", rows by ";", a row's parts by
// ",". This is not the shipped encoder — it is what the shipped encoder used to write.
function v1(over) {
  const one = board(over);
  const mi = one.doc.match_info;
  const seen = [0, 0];
  const rows = mi.players.map((p) => {
    const team = Number(p.team) === 1 ? 1 : 0;
    const slot = team * 6 + seen[team]++;
    const name = p.personaname ? encodeURIComponent(String(p.personaname)).replace(/~/g, "%7E") : "";
    return [slot, p.account_id, p.hero_id, p.net_worth, p.kills, p.deaths, p.assists, p.player_damage,
      p.objective_damage, p.player_healing, p.mvp_rank, name].join(",");
  });
  return ["1", mi.match_id, mi.duration_s, mi.winning_team,
    mi.team_score.length === 2 ? mi.team_score[0] : "",
    mi.team_score.length === 2 ? mi.team_score[1] : "", one.at, rows.join(";")].join("~");
}

// ---------- the checks ----------

function line(label, payload) {
  const encoded = encodeURIComponent(payload);
  console.log(
    "  " + label.padEnd(28) + String(payload.length).padStart(5) + " raw  " +
    String(encoded.length).padStart(5) + " encoded   (+" + (encoded.length - payload.length) + " for the escaping)");
  return encoded.length;
}

// What the shipped encoder's `num()` writes for a value: a rounded number, or 0 when the field is absent. Absent fields
// are NOT invented — the tool prints which ones a fixture did not carry — but the assertion has to expect what the
// encoder does with them, or it would be asserting a different encoder.
const round = (value) => {
  const n = Number(value);
  return isFinite(n) ? Math.round(n) : 0;
};

function roundTrip(label, encoder, one, expect) {
  const payload = encoder.encode(one, one.id);
  const encoded = encodeURIComponent(payload);
  const got = decode(encoded);

  assert.strictEqual(got.version, "4");
  assert.ok(got.lengthOk, label + ": len says " + got.len + " but the payload is " + payload.length + " characters");
  assert.strictEqual(got.match_id, String(expect.match_id));
  assert.strictEqual(got.duration_s, String(expect.duration_s));
  assert.strictEqual(got.winning_team, String(expect.winning_team));
  assert.strictEqual(got.score0, expect.score0);
  assert.strictEqual(got.score1, expect.score1);
  assert.strictEqual(got.at, String(one.at));

  // The rows: twelve, in v1's slot numbering, each an exact copy of the numbers that went in.
  assert.strictEqual(got.rows.length, expect.rows.length, label + ": rows survived");
  const seen = [0, 0];
  one.doc.match_info.players.forEach((p, i) => {
    const team = Number(p.team) === 1 ? 1 : 0;
    const slot = team * 6 + seen[team]++;
    const row = got.rows[i];
    assert.strictEqual(row.slot, slot, label + ": row " + i + " slot");
    assert.strictEqual(row.account, round(p.account_id));
    assert.strictEqual(row.hero, round(p.hero_id));
    assert.strictEqual(row.net_worth, round(p.net_worth));
    assert.strictEqual(row.kills, round(p.kills));
    assert.strictEqual(row.deaths, round(p.deaths));
    assert.strictEqual(row.assists, round(p.assists));
    assert.strictEqual(row.player_damage, round(p.player_damage));
    assert.strictEqual(row.objective_damage, round(p.objective_damage));
    assert.strictEqual(row.player_healing, round(p.player_healing));
    assert.strictEqual(row.mvp_rank, round(p.mvp_rank));
    assert.strictEqual(row.items, String(p.items || "").replace(/[~!.]/g, ""), label + ": row " + i + " items");
    assert.strictEqual(row.name, p.personaname || "", label + ": row " + i + " name");
  });

  // The band: same count, same order, same signs.
  assert.deepStrictEqual(got.band, (one.band || []).map((v) => (v === null || v === undefined ? null : round(v))),
    label + ": band survived in column order, unread columns null");

  // The souls by source: same slots, and every player's numbers aligned to the one dictionary of names.
  if (!(one.sources || []).length) {
    assert.deepStrictEqual(got.sources, [], label + ": no sources read means the empty field");
    assert.deepStrictEqual(got.sourcesHead, [], label + ": and no dictionary either");
  } else {
    // A player the panel gave no buckets for is not emitted at all, so the expectation is the sources that survive.
    const kept = one.sources.filter((source) => ((source.rows || []).length || (source.buckets || []).length));
    const union = [];
    kept.forEach((source) => (source.rows || []).forEach((row) => { if (union.indexOf(row.name) < 0) union.push(row.name); }));
    assert.deepStrictEqual(got.sourcesHead, union, label + ": sourcesHead is the union of names, in first-seen order");
    assert.strictEqual(got.sources.length, kept.length);
    kept.forEach((one2, i) => {
      const entry = got.sources[i];
      assert.strictEqual(entry.slot, one2.slot, label + ": source " + i + " slot");
      // every bucket the dictionary names, in dictionary order: this player's number, or null where he has no such bucket
      const want = union.map((bucket) => {
        const hit = (one2.rows || []).filter((row) => row.name === bucket)[0];
        return hit ? round(hit.value) : null;
      });
      assert.deepStrictEqual(entry.values, want, label + ": source " + i + " aligned to the dictionary");
      assert.strictEqual(entry.values.length, union.length, label + ": source " + i + " is as long as the dictionary");
    });
  }

  console.log("  ok  " + label + " — " + got.rows.length + " rows, band " + got.band.length + ", sources " +
    got.sources.length + ", len " + got.len + " = payload.length");
  return { payload: payload, encoded: encoded, decoded: got };
}

function main() {
  const file = SOURCE;
  const encoder = loadEncoder(file);
  const argv = process.argv.slice(2);
  const metaAt = argv.indexOf("--metadata");
  const metadata = metaAt >= 0 ? argv[metaAt + 1] : "";

  console.log("encoder: " + path.relative(process.cwd(), file) + " (boardPayload, num, itemsField, bandField, sourcesField)");
  assert.ok(encoder.version && encoder.version[1] === "4",
    "the shipped encoder does not write version \"4\": this test would prove the wrong contract");
  console.log("version: " + encoder.version[1] + " (the first field of every payload)");
  console.log("");

  // 1. THE FULL PAYLOAD: twelve rows with names, forty band columns, twelve players' souls by source.
  //    The board-only case is measured here too, because the honest comparison is v1 against the *same* board, so the
  //    band and the souls by source are not counted as if the separators change had paid for them.
  const full = board({ band: band(40), sources: sources(12) });
  console.log("full payload — 12 rows, 40 band columns, 12 players' souls by source:");
  const fullRun = roundTrip("full", encoder, full, {
    match_id: 155574694, duration_s: 3074, winning_team: 0, score0: "42", score1: "31",
    rows: new Array(12)
  });
  const boardOnly = board({ band: [], sources: [] });
  const boardPayloadOnly = encoder.encode(boardOnly, boardOnly.id);

  const fullLen = line("full", fullRun.payload);
  console.log("");
  console.log("the same board, past and present, and the empty-field case:");
  const boardLen = line("v4 board only", boardPayloadOnly);
  const v1Full = v1({ band: [], sources: [] });
  const v1Len = line("v1 board only", v1Full);
  console.log("  → v1 spent " + (v1Len - v1Full.length) + " characters being escaped (" + v1Len + " encoded for " +
    v1Full.length + " raw); v3 spends " + (boardLen - boardPayloadOnly.length) + " (" + boardLen + " encoded for " +
    boardPayloadOnly.length + " raw), so the same twelve rows are " + (v1Len - boardLen) + " characters shorter in the URL.");
  console.log("  → the band and the souls by source then ride along in that same payload for nothing: " +
    fullRun.payload.length + " raw / " + fullLen + " encoded, still no character that needs escaping.");
  console.log("  → %2C appears only from the v4 items commas: " + (fullRun.encoded.indexOf("%2C") >= 0) +
    " (each costs 2 extra characters; the ids and stems themselves need no escaping)");
  console.log("");

  // 2. A BOARD AND NOTHING ELSE: the band and the souls by source are the empty string, which the page reads as "no data".
  console.log("board-only payload — no band, no souls by source:");
  const boardRun = roundTrip("board-only", encoder, boardOnly, {
    match_id: 155574694, duration_s: 3074, winning_team: 0, score0: "42", score1: "31", rows: new Array(12)
  });
  const fields = boardRun.payload.split("~");
  assert.strictEqual(fields[8], "", "band is the empty string when nothing was read");
  assert.strictEqual(fields[9], "", "sources is the empty string when nothing was read");
  assert.strictEqual(fields[10], "", "and so is the bucket dictionary");
  assert.deepStrictEqual(boardRun.decoded.band, []);
  assert.deepStrictEqual(boardRun.decoded.sources, []);
  assert.deepStrictEqual(boardRun.decoded.sourcesHead, []);
  console.log("  ok  band, sources and sourcesHead are \"\" — not 0, and not a shorter list");
  console.log("");

  // 3. A NAME WITH THE SEPARATORS IN IT: a space (which encodeURIComponent DOES escape) and "~", "!", "." (which it does
  //    not, and which the encoder escapes by hand).
  console.log("a name that carries the separators: space, ~, !, .");
  const nasty = "a b~c!d.e %41 ünïcode";
  const tricky = board({ band: band(40), sources: sources(12) });
  tricky.doc.match_info.players[3].personaname = nasty;
  tricky.doc.match_info.players[7].personaname = "~";
  tricky.doc.match_info.players[9].personaname = "";
  const trickyRun = roundTrip("separators in a name", encoder, tricky, {
    match_id: 155574694, duration_s: 3074, winning_team: 0, score0: "42", score1: "31", rows: new Array(12)
  });
  const trickyLen = line("separators in a name", trickyRun.payload);
  assert.strictEqual(trickyRun.decoded.rows[3].name, nasty, "a name survives its own separators");
  assert.strictEqual(trickyRun.decoded.rows[7].name, "~");
  assert.strictEqual(trickyRun.decoded.rows[9].name, "", "a row with no name still decodes, with an empty name");
  console.log("");

  // 3b. BUCKET NAMES ARE FREE TEXT TOO: a source called "Kill.Assists!" or "a ~ b" must not break the dictionary it sits
  //     in, and a player who is missing a bucket must come out as an EMPTY element, not a zero and not a shorter entry.
  console.log("a bucket name that carries the separators, and a player without a bucket:");
  const named = board({ band: band(40), sources: [] });
  named.sources = [
    { slot: 0, rows: [{ name: "Kill.Assists!", value: 500 }, { name: "a ~ b", value: 250 }, { name: "Troopers", value: 900 }] },
    { slot: 1, rows: [{ name: "Troopers", value: 700 }] },
    { slot: 2, rows: [] }
  ];
  const namedRun = roundTrip("bucket names", encoder, named, {
    match_id: 155574694, duration_s: 3074, winning_team: 0, score0: "42", score1: "31", rows: new Array(12)
  });
  assert.deepStrictEqual(namedRun.decoded.sourcesHead, ["Kill.Assists!", "a ~ b", "Troopers"], "the names survive their own separators");
  assert.deepStrictEqual(namedRun.decoded.sources[0].values, [500, 250, 900]);
  assert.deepStrictEqual(namedRun.decoded.sources[1].values, [null, null, 700], "a player without a bucket gets an empty element");
  assert.strictEqual(namedRun.decoded.sources.length, 2, "a player with no buckets at all is left out");
  line("bucket names", namedRun.payload);
  console.log("  ok  \"Kill.Assists!\" and \"a ~ b\" round-trip; a missing bucket is null, never 0");
  console.log("");

  // 4. THE OTHER EMPTY CASES, each of which the page treats as "no data" and none of which is a zero.
  console.log("empty fields, none of which is a zero:");
  const bare = board({ band: [], sources: [] });
  bare.doc.match_info.team_score = [];          // no team_score in the record
  bare.doc.match_info.winning_team = null;      // no stated winner
  const bareRun = roundTrip("no score, no winner", encoder, bare, {
    match_id: 155574694, duration_s: 3074, winning_team: -1, score0: "", score1: "", rows: new Array(12)
  });
  assert.strictEqual(bareRun.payload.split("~")[3], "-1", "an unknown winner is -1, not 0");
  console.log("  ok  no team_score → both score fields empty; winning_team null → \"-1\"; band and sources → \"\"");

  // `rows` is legally "" too, though the reader above never emits it: it returns "" for a whole payload rather than an
  // empty rows field. The decoder must still accept the shape the spec allows.
  const padded = (() => {
    // The first ten fields of a payload whose rows, band and sources are all empty, then the length computed the way the
    // encoder computes it, so the check is honest.
    const head = ["4", "155574694", "3074", "-1", "", "", "1766332800000", "", "", "", ""].join("~");
    let len = "";
    for (let i = 0; i < 3; i++) { const next = String(head.length + 1 + len.length); if (next === len) break; len = next; }
    return head + "~" + len;
  })();
  const hollowDecoded = decode(padded);
  assert.deepStrictEqual(hollowDecoded.rows, [], "an empty rows field is zero rows, not a malformed row");
  assert.deepStrictEqual(hollowDecoded.band, []);
  assert.deepStrictEqual(hollowDecoded.sources, []);
  assert.deepStrictEqual(hollowDecoded.sourcesHead, []);
  assert.ok(hollowDecoded.lengthOk);
  console.log("  ok  rows/band/sources/sourcesHead all empty decodes to no rows and no data, and len still checks out");
  console.log("");

  // 4b. A PARTIAL BAND: unread columns are null end to end — packed as empty elements, decoded as null, never 0.
  console.log("a partial band — unread columns stay null, never 0:");
  const partial = board({ band: [100, null, -50, null, 25], sources: [] });
  const partialRun = roundTrip("partial band", encoder, partial, {
    match_id: 155574694, duration_s: 3074, winning_team: 0, score0: "42", score1: "31", rows: new Array(12)
  });
  assert.deepStrictEqual(partialRun.decoded.band, [100, null, -50, null, 25], "unread columns round-trip as null");
  assert.ok(partialRun.payload.split("~")[8].indexOf("..") >= 0, "the unread columns pack as empty elements");
  console.log("");

  // 5. A URL CUT SHORT IS VISIBLE, which is the only reason the length is in the payload at all. Whatever the channel
  //    does to a long URL — and nobody has measured its ceiling — the page can tell a complete payload from a piece of
  //    one: either the fields no longer split into eleven, or the length field disagrees with the string.
  console.log("a truncated payload is detectable:");
  const detect = (payload) => {
    let got = null;
    try { got = decode(payload); } catch (e) { return "field count"; }
    return got.lengthOk ? false : "length field";
  };
  [1, 10, 60, 200].forEach((cut) => {
    const whole = boardRun.payload;
    const short = whole.slice(0, whole.length - cut);
    const how = detect(short);
    assert.ok(how, "cutting " + cut + " characters must be detectable, and it was not");
    console.log("  ok  cut " + String(cut).padStart(3) + " chars off the end → detected by the " + how);
  });
  console.log("");

  // 6. THE BAND THAT ARRIVES AFTER THE PRESS. The URL is built once, at the press; a graphs pass that finishes afterwards
  //    is not in it, and the page can ask for it by title. Two things are provable here with the shipped encoder: that the
  //    pass's timestamps never reach the payload, and that the same board before and after the pass differs only in the
  //    band (and in the length that follows it).
  console.log("the band arriving after the press:");
  const beforePass = board({ band: [], sources: [], bandAt: 0, sourcesAt: 0 });
  const afterPass = board({ band: band(40), sources: sources(12), bandAt: 1766332801234, sourcesAt: 1766332802345 });
  const stamped = board({ band: band(40), sources: sources(12), bandAt: 1, sourcesAt: 2 });
  const plain = board({ band: band(40), sources: sources(12) });
  assert.strictEqual(encoder.encode(stamped, stamped.id), encoder.encode(plain, plain.id),
    "bandAt/sourcesAt are the host's bookkeeping: they must not reach the payload");
  console.log("  ok  bandAt and sourcesAt do not change a character of the payload (the page never sees a clock)");

  const wasSent = encoder.encode(beforePass, beforePass.id).split("~");
  const willSend = encoder.encode(afterPass, afterPass.id).split("~");
  assert.strictEqual(wasSent[8], "", "before the pass the band field is empty, which is the URL the page complains about");
  assert.strictEqual(wasSent[9], "", "and so is the souls-by-source field");
  assert.strictEqual(willSend[8], band(40).join("."), "after the pass the same board carries the band");
  assert.strictEqual(willSend[9].indexOf("0."), 0, "and the souls by source, aligned to their dictionary");
  assert.notStrictEqual(wasSent[11], willSend[11], "the length field moves with it, as it must");
  ["1", "2", "3", "4", "5", "6", "7"].forEach((i) => {
    assert.strictEqual(wasSent[i], willSend[i], "field " + i + " is unchanged by the pass");
  });
  assert.strictEqual(willSend[0], "4");
  const afterDecoded = decode(encodeURIComponent(willSend.join("~")));
  assert.deepStrictEqual(afterDecoded.band, band(40), "and it decodes");
  assert.strictEqual(afterDecoded.rows.length, 12);
  console.log("  ok  the same board before/after the pass differs only in band, sources and len: " +
    encodeURIComponent(wasSent.join("~")).length + " encoded → " +
    encodeURIComponent(willSend.join("~")).length + " encoded");
  console.log("");

  // 7. `2DPS:WANT:BOARD <id>` AND `2DPS:WANT:BAND <id>`, DRIVEN THROUGH THE SHIPPED CODE. The functions are extracted
  //    from `2d_poststats.js` (see loadHost) and run against stubs for the five engine things they touch, so the branches
  //    below are the ones that will run in the game. `open` records its arguments instead of navigating, which is the
  //    measurement that matters: how many reloads, and which id.
  console.log("the delivery, driven through the shipped ask/ready/deliver code:");
  const match = "155574694";
  /* THE DOCUMENT THE PANEL HOLDS, in the shape `open()` builds it. A delivery appends `#g=<payload>` to exactly this,
     and the page reads `g=` out of `HASH`, hash included — which is why the fragment can be both a same-document
     navigation and a board a reloaded document still finds on its first frame. */
  const OPEN_URL = "https://greamos.github.io/deadlock-postgame-map/replay.html?v=183&k=1&m=";
  const boardWith = (extra) => board(Object.assign({ id: match, at: 1766332800000 }, extra || {}));
  const shared = () => {
    const slots = { current: null };
    return slots;
  };

  // A. THE CAREER PATH OF THE FIRST REAL PRESS: the panel opens before the board exists, the page asks for it, and the
  //    graphs are still being read when the board lands.
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0;   // the panel is up on this match, opened with no board
    const held = OPEN_URL + match + "&n=3";                      // the document it is holding, as `open` built it
    host.st.open = true; host.st.id = match; host.st.src = 0;
    host.st.url = held;
    host.askBoard(" " + match);
    assert.strictEqual(host.stub.opens.length, 0, "nothing to deliver while the board does not exist");
    assert.strictEqual(host.stub.urls.length, 0);
    boards.current = boardWith({ band: [], sources: [], graphsAt: 0 });   // 00:59:27: the board lands
    host.tick(match, "board", host.stub.clock, 3);
    assert.strictEqual(host.stub.urls.length, 0, "the board is in hand but the graphs are still reading: wait for both");
    boards.current.band = band(40); boards.current.sources = sources(12);
    boards.current.bandAt = boards.current.graphsAt = 1766332802000;      // 00:59:29: the pass is over
    host.tick(match, "board", host.stub.clock, 3);
    /* THE DELIVERY IS A FRAGMENT, so the panel is never reopened and the document the reader is looking at survives —
       which is the only way the page's crossfade has two sides to work with. */
    assert.strictEqual(host.stub.urls.length, 1, "one fragment, and only one");
    assert.strictEqual(host.stub.opens.length, 0, "and no reopen: the document on screen is the one that gets it");
    assert.strictEqual(host.stub.urls[0].indexOf(held + "#g="), 0, "the fragment lands on the URL it holds");
    const carried = decodeURIComponent(host.stub.urls[0].slice((held + "#g=").length));
    assert.ok(carried.indexOf(band(40).join(".")) > 0 || carried.indexOf("~") > 0, "and it carries the payload");
    assert.strictEqual(host.st.boardInUrl, match, "the URL it holds now has the board");
    host.tick(match, "board", host.stub.clock, 3);
    assert.strictEqual(host.stub.urls.length, 1, "and no second fragment from the same watch");
    console.log("  ok  Career path: board lands late, graphs finish, ONE fragment carrying both, no reopen (" +
      host.stub.logs.filter((one) => one.startsWith("delivering") || one.startsWith("sent ")).join(" | ") + ")");
  }

  // A2. A PANEL WITH NO URL TO APPEND TO still has the old answer: reopen once, with the board in the query.
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0; host.st.url = "";
    boards.current = boardWith({ band: band(40), sources: [], graphsAt: 1, bandAt: 1 });
    host.askBoard(" " + match);
    assert.strictEqual(host.stub.urls.length, 0, "no URL, no fragment");
    assert.strictEqual(host.stub.opens.length, 1, "the reopen is the fallback and it still works");
    assert.deepStrictEqual(host.stub.opens[0], [0, true, false, match], "the same path it always was");
    console.log("  ok  no URL to append to: the reopen is still the fallback");
  }

  // B. ONE DELIVERY PER MATCH, whatever asks second.
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0;
    boards.current = boardWith({ band: band(40), sources: [], graphsAt: 1, bandAt: 1, sourcesAt: 0 });
    host.askBoard(" " + match);
    assert.strictEqual(host.stub.opens.length, 1, "the board and the band are both in hand: deliver at once");
    host.askBand(" " + match);
    host.askBoard(" " + match);
    assert.strictEqual(host.stub.opens.length, 1, "a second request for the same match reloads nothing");
    assert.ok(host.stub.logs.some((one) => one.indexOf("one delivery is already spent") >= 0), "and says why");
    console.log("  ok  one delivery per match: a second request is refused and logged");
  }

  // C. THE FOUR IGNORES.
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0;
    boards.current = boardWith({ graphsAt: 1 });
    const ask = (kind, text, state) => {
      const fresh = loadHost(SOURCE, boards);
      Object.assign(fresh.st, { open: true, id: match, src: 0 }, state || {});
      (kind === "board" ? fresh.askBoard : fresh.askBand)(text);
      fresh.tick(match, kind, fresh.stub.clock, 3);
      return fresh.stub.opens.length;
    };
    assert.strictEqual(ask("board", " 111111111"), 0, "another match asks: ignored");
    assert.strictEqual(ask("board", " none"), 0, "no id in the title: ignored");
    assert.strictEqual(ask("board", " " + match, { src: 1 }), 0, "Sage's page is open: ignored");
    assert.strictEqual(ask("board", " " + match, { boardInUrl: match }), 0, "the URL already carried the board: ignored");
    assert.strictEqual(ask("band", " " + match, { bandInUrl: match }), 0, "the URL already carried the band: ignored");
    assert.strictEqual(ask("board", " " + match, { open: false }), 0, "no page of ours open: ignored");
    console.log("  ok  the four ignores: another match, no id, not our page, already carried");
  }

  // D. A BAND REQUEST ON A PAGE THAT HAS EVERYTHING, AND ONE THAT IS MISSING ONLY THE BAND.
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0;
    host.st.boardInUrl = match;                              // the URL it is holding has the board
    boards.current = boardWith({ band: [], sources: [], graphsAt: 0 });   // and the pass is reading
    host.askBand(" " + match);
    host.tick(match, "band", host.stub.clock, 3);
    assert.strictEqual(host.stub.opens.length, 0, "a band that is still being read is not a reason to reload");
    boards.current.band = band(40); boards.current.bandAt = 1; boards.current.graphsAt = 1;
    host.tick(match, "band", host.stub.clock, 3);
    assert.strictEqual(host.stub.opens.length, 1, "when the band lands, one reload carries it");
  }
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0;
    host.st.boardInUrl = match;
    boards.current = boardWith({ band: [], sources: [], graphsAt: 1 });   // pass over, no band
    host.askBand(" " + match);
    host.tick(match, "band", host.stub.clock, 3);
    assert.strictEqual(host.stub.opens.length, 0, "a reload to deliver an empty band is the page blinking for nothing");
    assert.ok(host.stub.logs.some((one) => one.indexOf("not reopening") >= 0), "and the watch says so instead of waiting");
    console.log("  ok  a band nobody could read reloads nothing, and the watch stops with a reason");
  }

  // E. A GRAPHS PASS THAT NEVER REPORTS does not hold the board hostage: after GRAPH_WAIT_MS the board goes alone.
  {
    const boards = shared();
    const host = loadHost(SOURCE, boards);
    host.st.open = true; host.st.id = match; host.st.src = 0;
    host.askBoard(" " + match);
    boards.current = boardWith({ band: [], sources: [], graphsAt: 0 });
    for (let i = 0; i < 7; i++) host.tick(match, "board", 1766332800000, 3);   // 7 s of looks, one second apart
    assert.strictEqual(host.stub.opens.length, 1, "the board is delivered after the wait, band or no band");
    console.log("  ok  a pass that never reports: the board still arrives, after GRAPH_WAIT_MS (6 s)");
  }
  console.log("");

  // 8. AND THE TWO FILES AGREE ON THE VOCABULARY, which is the only thing a title protocol has: a literal in each file.
  const host = fs.readFileSync(SOURCE, "utf8");
  const readerSrc = fs.readFileSync(path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js"), "utf8");
  assert.ok(host.indexOf('var WANT_BOARD = "2DPS:WANT:BOARD"') >= 0, "the host declares the board request");
  assert.ok(host.indexOf('var WANT_BAND = "2DPS:WANT:BAND"') >= 0, "and the band request");
  assert.ok(host.indexOf("said.indexOf(WANT_BOARD) === 0") >= 0, "and reads the board request off the title");
  assert.ok(host.indexOf("said.indexOf(WANT_BAND) === 0") >= 0, "and the band request");
  assert.ok(/board\.bandAt = band \? now : 0;/.test(readerSrc), "the reader stamps the band when the pass gives it one");
  assert.ok(/board\.sourcesAt = sources \? now : 0;/.test(readerSrc), "and the souls by source");
  assert.ok(/board\.graphsAt = now;/.test(readerSrc), "and that the pass is over, whatever it found");
  assert.ok(host.indexOf("open(AUTO_SRC, true, false, match)") >= 0, "the delivery goes through the reopen path with the asked id");
  console.log("2DPS:WANT:BOARD / 2DPS:WANT:BAND, the vocabulary both files carry:");
  console.log("  ok  both requests declared and read, bandAt/sourcesAt/graphsAt stamped, delivery reuses open(AUTO_SRC, true, …, match)");

  // 9. THE RE-ARM, WHICH IS THE THING THAT WAS MISSING (2026-12-17, second session: not one line from the reader for the
  //    second match). Two engine events plus a visibility look must all reach `wake`, and `wake` must re-run the arm.
  //    The reader's own functions need the whole panel tree, so what is asserted here is that the arms exist and that the
  //    send key names the match — the property the re-arm depends on, since a new match must never be blocked by the last.
  assert.ok(readerSrc.indexOf('RegisterForUnhandledEvent("CitadelMatchDetailsUpdated"') >= 0, "the reader wakes on the match-updated event");
  assert.ok(readerSrc.indexOf('RegisterEventHandler("CitadelPostGameSelectScreenIndex"') >= 0, "and on the screen pick, as a page event");
  assert.ok(readerSrc.indexOf('RegisterForUnhandledEvent("CitadelPostGameSelectScreenIndex"') >= 0, "and asks for it as an unhandled event too, in case");
  assert.ok(/function wake\(cause, id\)/.test(readerSrc), "one wake function, cancelling the chain before it re-arms");
  assert.ok(/"PageVisible"/.test(readerSrc) && /function pageVisible\(\)/.test(readerSrc), "the visibility look pak11 uses");
  assert.ok(readerSrc.indexOf("idleTimer = $.Schedule(IDLE_S, idle)") >= 0, "and the once-a-second loop that keeps it alive");
  assert.ok(host.indexOf("the board is not in hand yet; this URL carries no board") >= 0, "the host says when a press carries no board");

  // The key: a new match is a new key, so re-arming cannot re-send the last one.
  const keyOf = new Function(extract(readerSrc, "boardKey") + "\nreturn boardKey;")();
  const one = { id: "155574694", teams: [{ rows: new Array(6) }, { rows: new Array(6) }] };
  const two = { id: "155628512", teams: [{ rows: new Array(6) }, { rows: new Array(6) }] };
  assert.notStrictEqual(keyOf(one), keyOf(two), "a new match is a new send key");
  assert.strictEqual(keyOf(one), keyOf(one), "and the same board keeps its own, so a repeat is still refused");
  console.log("2DPS re-arm:");
  console.log('  ok  two engine events + the PageVisible look all wake the reader; boardKey("155574694") ≠ boardKey("155628512")');
  console.log("");

  // 5. A REAL MATCH, when one is named.
  if (metadata) {
    const doc = JSON.parse(fs.readFileSync(metadata, "utf8"));
    const mi = doc.match_info || doc;
    const players = mi.players || [];
    const one = { id: String(mi.match_id), at: 1766332800000, doc: { match_info: mi }, band: [], sources: [] };
    console.log("real match " + mi.match_id + " from " + path.basename(metadata) + ":");
    const run = roundTrip("real match", encoder, one, {
      match_id: mi.match_id, duration_s: mi.duration_s,
      winning_team: (mi.winning_team === null || mi.winning_team === undefined) ? -1 : mi.winning_team,
      score0: (mi.team_score || []).length === 2 ? String(mi.team_score[0]) : "",
      score1: (mi.team_score || []).length === 2 ? String(mi.team_score[1]) : "",
      rows: players
    });
    line("real match", run.payload);
    const missing = ["player_damage", "objective_damage", "player_healing", "personaname"]
      .filter((key) => players.every((p) => p[key] === undefined || p[key] === null || p[key] === ""));
    if (missing.length) {
      console.log("  note: this document carries no " + missing.join(", ") + " for any player, so those read 0 and the" +
        " names are empty — the game's own scoreboard does carry them, and this fixture is a provider document.");
    }
    console.log("");
    console.log("payload:");
    console.log(run.payload);
    console.log("");
    console.log("url fragment:");
    console.log("&g=" + run.encoded);
    console.log("");
  }

  // 10. THE DIAGNOSTIC DUMP, DRIVEN. `dumpLine`/`dumpTree` are extracted from `2d_native.js` and run against fake panels,
  //     because the value of a dump is entirely in its line shape: a dump whose indentation is wrong, whose Label text is
  //     missing, or which throws on one odd panel answers nothing and costs a whole game restart to find out.
  {
    const reader = fs.readFileSync(path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js"), "utf8");
    const lines = [];
    const code = [
      extractVar(reader, "DUMP_MAX"), extractVar(reader, "DUMP_DEPTH"), extractVar(reader, "dumpedLines"),
      extract(reader, "dumpLine"), extract(reader, "dumpTree")
    ].join("\n\n");
    const make = new Function("DUMP", "ok", "say",
      code.replace(/var DUMP_MAX/, "var DUMP_MAX").replace(/^(?!\\s*\/\/)/gm, "") +
      "\nreturn { dumpLine: dumpLine, dumpTree: dumpTree, spent: function () { return dumpedLines; }, cap: function () { return DUMP_MAX; } };");
    const api = make(true, () => true, (line) => lines.push(line));

    function fake(spec) {
      const panel = {
        id: spec.id || "",
        paneltype: spec.label ? "Label" : "Panel",
        text: spec.text,
        GetAttributeString: (name, fallback) => (spec.cls !== undefined ? spec.cls : fallback),
        GetChildCount: () => (spec.children || []).length,
        GetChild: (i) => (spec.children || [])[i] || null
      };
      if (spec.textThrows) Object.defineProperty(panel, "text", { get() { throw new Error("no text"); } });
      return panel;
    }

    // A line per node, indented with "··", id then class then — for a Label only — its text.
    assert.strictEqual(api.dumpLine(fake({ id: "Graphs", cls: "DontShowSwitchPage" }), 0), "Graphs .DontShowSwitchPage");
    assert.strictEqual(api.dumpLine(fake({ id: "Column", cls: "Column Wide" }), 2), "····Column .Column.Wide");
    assert.strictEqual(api.dumpLine(fake({ label: true, text: "27:51" }), 1), '·· "27:51"');
    assert.strictEqual(api.dumpLine(fake({ label: true, textThrows: true }), 1), '·· "<notext>"');
    const long = "x".repeat(80);
    assert.strictEqual(api.dumpLine(fake({ label: true, text: long }), 0), ' "' + "x".repeat(60) + '…"');
    assert.strictEqual(api.dumpLine(fake({ label: true, text: "a\n b" }), 0), ' "a b"', "a newline in a label cannot break the line");
    console.log("dump: line shape");
    console.log("  ok  id, class with spaces as dots, indent by depth, Label text, <notext>, 60-char cut, one line per node");

    // The tree: header, depth cap 8, budget.
    const deep = (n) => fake({ id: "d" + n, children: n > 0 ? [deep(n - 1)] : [] });
    lines.length = 0;
    api.dumpTree(deep(12), 12, 100, "deep");
    assert.ok(lines[0].indexOf("dump: deep (") === 0, "the header is `dump: <label> (<n> nodes, depth <d>)`");
    assert.strictEqual(lines.length, 10, "depth capped at 8: header + root + 8 levels");
    assert.ok(lines[1].indexOf("dump: d12") === 0, "the root is level 0");
    assert.ok(lines[9].indexOf("dump: " + "·".repeat(16) + "d4") === 0, "and depth 8 is where it stops");

    const wide = fake({ id: "root", children: new Array(300).fill(0).map((_, i) => fake({ id: "c" + i })) });
    lines.length = 0;
    api.dumpTree(wide, 1, 50, "wide");
    assert.strictEqual(lines.length, 51, "the budget is a hard node count: header + root + 49 children");
    console.log("dump: the tree");
    console.log("  ok  header shape, depth cap 8, and a node budget that is counted, not hoped for");

    // The console is not a log file: the whole session is capped, and a dump asked for after the cap says so instead of
    // emitting anything. (The loop is bounded here because the cap makes further dumps no-ops — in the game there is one
    // dump per page show, not a loop.)
    // Enough repeats to exhaust whatever DUMP_MAX is: the page dump made the cap 4200, so 40 rounds of 51 lines no longer
    // reached it. The assertion is about the cap holding, not about the number.
    for (let i = 0; i < 200; i++) api.dumpTree(wide, 1, 50, "repeat");
    assert.ok(api.spent() <= api.cap(), "the cap holds: " + api.spent() + " lines against a cap of " + api.cap());
    lines.length = 0;
    api.dumpTree(wide, 1, 50, "after the cap");
    assert.deepStrictEqual(lines, ["dump: after the cap skipped (the line budget is spent)"],
      "a dump after the cap emits one line saying so, not a wall of nodes and not silence");
    console.log("  ok  the cap holds at " + api.spent() + " lines (DUMP_MAX " + api.cap() + "), and a later dump says why it is empty");
    console.log("");
  }

  // 11. THE REPLAY ATTRIBUTE PROBE, DRIVEN. `attrProbe` is extracted from `2d_native.js` and run against fake panels,
  //     because its whole value is the line it prints: one line, only when something answered, every call guarded, and a
  //     panel that throws on every property must produce nothing rather than an error.
  {
    const reader = fs.readFileSync(path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js"), "utf8");
    const lines = [];
    const code = [extractVar(reader, "ATTRS"), extractVar(reader, "DIALOG_VARS"), extract(reader, "attrProbe")].join("\n\n");
    const make = new Function("DUMP", "ok", "say",
      code + "\nreturn { probe: attrProbe, tries: function () { return ATTRS.length; } };");
    const api = make(true, () => true, (line) => lines.push(line));

    const panel = (answers, opts) => Object.assign({
      paneltype: "Panel",
      GetAttributeString: (name, fallback) => {
        if (answers[name] !== undefined) return answers[name];
        if (opts && opts.throwsOnAll) throw new Error("no attribute " + name);
        return fallback;
      },
      GetDialogVariable: (name) => {
        if (opts && opts.throwsOnAll) throw new Error("no dialog " + name);
        return (opts && opts.vars ? opts.vars[name] : "") || "";
      }
    }, opts && opts.label ? { paneltype: "Label", text: opts.label } : {});

    const url = "http://replay.example/155644601.dem.bz2?salt=abc";
    lines.length = 0;
    api.probe(panel({ "data-url": url, url: url }, { vars: { match_id: "155644601" } }), "ReplayButton");
    assert.strictEqual(lines.length, 1, "one line for one panel, however many names answered");
    assert.strictEqual(lines[0], 'dump: attrs ReplayButton data-url="' + url + '" url="' + url + '" dialog.match_id="155644601"');
    console.log("dump: the attribute probe");
    console.log("  ok  one line, names and quoted values in the list's order, dialog variables after them");

    lines.length = 0;
    api.probe(panel({}, { label: "REPLAY EXPIRED" }), "ReplayExpiredLabel");
    assert.strictEqual(lines[0], 'dump: attrs ReplayExpiredLabel text="REPLAY EXPIRED"', "a Label's text is read");
    lines.length = 0;
    api.probe(panel({}, { throwsOnAll: true }), "a panel that throws on everything");
    assert.deepStrictEqual(lines, [], "a panel that throws on every property prints nothing and throws nothing");
    lines.length = 0;
    api.probe(panel({}), "a panel with nothing to say");
    assert.deepStrictEqual(lines, [], "a panel with no attributes and no variables prints nothing at all");
    console.log("  ok  a Label's text travels, and a probe that answers nothing prints nothing — never an error");
    console.log("  (" + api.tries() + " attribute names tried per panel, and 3 dialog variables)");
    console.log("");
  }

  // 12. THE SwitchPage PROBE, DRIVEN. It is one press and one line, and both are the whole value: the press must go to
  //     the panel that exists (in its own try), the line must name what it found, and a missing SwitchPage must say so
  //     rather than press something else.
  {
    const reader = fs.readFileSync(path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js"), "utf8");
    const said = [], dumpedTree = [], fired = [];
    const code = [extractVar(reader, "dumped"), "idOf", "classOf", "dotted", "typeOf", "pressSwitchPage", "dumpSwitchPage"]
      .map((one) => (one.startsWith("var ") ? one : extract(reader, one))).join("\n\n");
    const make = new Function("$", "ok", "say", "dumpTree", "DUMP",
      code + "\nreturn { probe: dumpSwitchPage, dumped: dumped };");
    // `ok()` is the file's own rule — a live panel is `IsValid()` — so the stub says exactly that; a stub that answered
    // "yes" for everything would let the probe walk past a null panel and prove nothing.
    const valid = (panel) => !!(panel && panel.IsValid && panel.IsValid());
    const api = make(
      { DispatchEvent: (...args) => fired.push(args) },
      valid,
      (line) => said.push(line),
      (panel, depth, budget, label) => dumpedTree.push([depth, budget, label]),
      true
    );

    const switchPage = {
      id: "SwitchPage",
      paneltype: "Button",
      IsValid: () => true,
      GetChildCount: () => 2,
      GetAttributeString: (name, fallback) => (name === "class" ? "SwitchPage TeamToggle" : fallback)
    };
    const graphs = { IsValid: () => true, FindChildTraverse: (id) => (id === "SwitchPage" ? switchPage : null) };

    api.probe(graphs);
    assert.strictEqual(said[0], 'dump: SwitchPage: id "SwitchPage" class .SwitchPage.TeamToggle, paneltype Button, 2 children');
    assert.ok(said.indexOf("dump: SwitchPage press: Activated(panel) accepted — the band needs the team view") >= 0,
      "the press names the form that worked: " + JSON.stringify(said));
    assert.deepStrictEqual(dumpedTree, [[3, 60, "SwitchPage"]], "its subtree is dumped at depth 3");
    assert.deepStrictEqual(fired, [["Activated", switchPage]], "TWO arguments, which is the form the live log said the engine takes");
    assert.strictEqual(api.dumped.switchPage, true, "which arms the row-count line");
    assert.strictEqual(api.dumped.pressed, true, "and records that the press went through");

    said.length = 0; fired.length = 0; dumpedTree.length = 0;
    const bare = make({ DispatchEvent: (...args) => fired.push(args) }, valid, (line) => said.push(line),
      (panel, depth, budget, label) => dumpedTree.push([depth, budget, label]), true);
    bare.probe({ IsValid: () => true, FindChildTraverse: () => null });
    assert.deepStrictEqual(said, ["dump: no #SwitchPage under the graph root; the team view was not tried"]);
    assert.deepStrictEqual(fired, [], "nothing is pressed when the control is not there");
    assert.deepStrictEqual(dumpedTree, []);
    assert.strictEqual(bare.dumped.switchPage, false, "and the row-count line is not armed");
    assert.strictEqual(bare.dumped.pressed, false, "nothing was pressed");
    // The rule the view step runs on, extracted and asserted: two rows means the team view is already there, so the same
    // toggle must NOT be pressed.
    {
      const rule = new Function(extract(reader, "needsViewSwitch") + "\nreturn needsViewSwitch;")();
      assert.strictEqual(rule(2), false, "two rows: already the team view, do not press");
      [0, 1, 3, 5, 9, 12, -1].forEach((rows) => assert.strictEqual(rule(rows), true, rows + " rows: the view has to be switched"));
      assert.ok(reader.indexOf('changeView(graphs, false, "the souls by source need the player view")') >= 0,
        "the sources get the player view through the same rule, not a press of their own");
      // THE READ-WRITE-RESTORE, as wiring: record before touching, write only when it differs, put back on every exit.
      assert.ok(reader.indexOf("kindState.saved = currentKind(graphs)") >= 0,
        "the reader's label is recorded before anything is touched");
      assert.ok(reader.indexOf("chooseType(graphs, TYPE_SOULS)") >= 0 && reader.indexOf("chooseType(graphs, TYPE_SOURCES)") >= 0,
        "both type writes go through the same conditional setter");
      assert.ok(reader.indexOf("changeView(graphs, true, \"the band needs the team view\")") >= 0, "and so do both view presses");
      assert.ok((reader.match(/restoreGraph\(graphs\)/g) || []).length >= 2, "the restore runs on the early exits and on finish");
    }

    console.log("dump: the SwitchPage probe");
    console.log("  ok  describes the control, dumps its subtree at depth 3, presses it once — and presses nothing when absent");
    console.log("  ok  needsViewSwitch: 2 rows spares the toggle, anything else presses it; the sources press it back on the same rule");
    console.log("");
  }

  // 13. THE BAND GATE, DRIVEN. `teamOfName`/`pairFromPlayers`/`columnTotals` are the fix for "the band is voided because
  //     the tooltip did not have two rows": they are extracted from `2d_native.js` and run against the shapes this client
  //     actually produces — one row per player — and against the ones that must still be refused. Slice 1 added a COLOUR
  //     column: a map from `colourMapFor`'s shape, empty here, so these cases prove the text routes that remain for a
  //     client whose rows carry names.
  {
    const reader = fs.readFileSync(path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js"), "utf8");
    const code = [extractVar(reader, "TEAM_TOLERANCE"), extract(reader, "teamOfName"), extract(reader, "pairFromPlayers"),
      extract(reader, "pairOf"), extract(reader, "sumByColour"), extract(reader, "columnTotals")].join("\n\n");
    const api = new Function(code + "\nreturn { teamOfName: teamOfName, pairFromPlayers: pairFromPlayers, pairOf: pairOf, columnTotals: columnTotals };")();
    // No colour was readable: the map names nobody, which is the client whose rows carry text.
    const noColours = { by: {}, named: 0, total: 6, twins: 0, bare: 6 };

    const board = { teams: [
      { rows: [{ personaname: "Ann" }, { personaname: "Bob" }, { personaname: "Cy" }] },
      { rows: [{ personaname: "Dee" }, { personaname: "Eve" }, { personaname: "Ann" }] }   // "Ann" on both sides
    ] };
    const totals = [100000, 90000];
    const tip = (rows) => ({ rows: rows, sig: rows.map((r) => r.name + r.value).join("|") });

    assert.strictEqual(api.teamOfName(board, "Ann"), -1, "a name on both sides names nobody");
    assert.strictEqual(api.teamOfName(board, "Bob"), 0);
    assert.strictEqual(api.teamOfName(board, "Dee"), 1);
    assert.strictEqual(api.teamOfName(board, "  bob "), 0, "whitespace and case do not matter");
    assert.strictEqual(api.teamOfName(board, "Nobody"), -1);

    // THE SHAPE THE CLIENT DRAWS: one row per player, summed per team.
    const playerShape = tip([{ name: "Bob", value: 60000 }, { name: "Cy", value: 40000 }, { name: "Dee", value: 90000 }]);
    assert.deepStrictEqual(api.pairFromPlayers(playerShape, board), [100000, 90000]);
    assert.deepStrictEqual(api.columnTotals(playerShape, noColours, board, totals, true).pair, [100000, 90000],
      "the last column's sums are the totals, so the graph is this match's");
    assert.strictEqual(api.columnTotals(playerShape, noColours, board, totals, true).how, "names",
      "and the route that answered is kept, so the log can name it");
    console.log("dump: the band gate");
    console.log("  ok  a player per row is summed per team: 5 rows are as good as the two-row team shape");

    // AND THE REFUSALS, which are the reason the gate is a sum and not a shrug.
    assert.strictEqual(api.pairFromPlayers(tip([{ name: "Bob", value: 10 }, { name: "Nobody", value: 20 }]), board), null,
      "a row that names nobody voids the column");
    assert.strictEqual(api.pairFromPlayers(tip([{ name: "Bob", value: 10 }, { name: "Bob", value: 20 }]), board), null,
      "the same name twice voids it");
    assert.strictEqual(api.columnTotals(playerShape, noColours, board, [200000, 20000], true).pair, null,
      "sums that are wildly off the totals are refused, not written");
    assert.deepStrictEqual(api.columnTotals(playerShape, noColours, board, [200000, 20000], false).pair, [100000, 90000],
      "but a middle column is not checked against the totals, because mid-match they are not the totals");
    assert.strictEqual(api.columnTotals(playerShape, noColours, board, [200000, 20000], true).why, "totals",
      "an identification that fails says it was the totals, not a column shape");
    assert.deepStrictEqual(api.columnTotals(tip([{ name: "Amber", value: 100000 }, { name: "Sapphire", value: 90000 }]),
      noColours, board, totals, true).pair, [100000, 90000], "the two-row team shape still pairs, as the fast path");
    console.log("  ok  an unattributable name, a repeated name and a wrong column are voided; the two-row pairing still wins");
    console.log("");
  }

  // 14. THE TOOLTIP WALKER, DRIVEN, against the shape the client itself dumped on 2026-12-17 15:26: no row class, no
  //     `.ValueLabel`, no `.MatchTime`, no heroid — a row is `#ColorBar`, `#HeroImage`, value, percent, and the clock row
  //     holds one text. These are the slices that decide whether the band can add up at all, so they are run against fakes
  //     of exactly that tree rather than proved by grepping for the names.
  {
    const reader = fs.readFileSync(path.join(__dirname, "..", "panorama", "scripts", "post_game", "2d_native.js"), "utf8");
    const code = [extractVar(reader, "TIP_CONTENTS"), extractVar(reader, "TIP_BAR"), extractVar(reader, "TIP_HERO"),
      extractVar(reader, "TEAM_TOLERANCE"), extractVar(reader, "tipFault"), extractVar(reader, "tipUse"),
      extractVar(reader, "colourCache"),
      "function ok(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }",
      "function num(text) { var n = parseInt(String(text === undefined || text === null ? \"\" : text).replace(/[^0-9-]/g, \"\"), 10); return isFinite(n) ? n : 0; }",
      "function typeOf(panel) { try { return String(panel.paneltype || \"?\"); } catch (e) { return \"?\"; } }",
      "function idOf(panel) { try { return String(panel.id === undefined || panel.id === null ? \"\" : panel.id); } catch (e) { return \"\"; } }",
      extract(reader, "secs"), extract(reader, "inlineColour"), extract(reader, "swatchColour"), extract(reader, "barColour"),
      extract(reader, "heroOf"),
      extract(reader, "textsOf"), extract(reader, "valueIn"), extract(reader, "tipRow"), extract(reader, "isRow"),
      extract(reader, "holdsRow"), extract(reader, "tipStructure"),
      extract(reader, "tipRows"), extract(reader, "readTip"), extract(reader, "colourMapFor"), extract(reader, "playerOf"),
      extract(reader, "sumByColour"), extract(reader, "columnTotals"), extract(reader, "teamOfName"),
      extract(reader, "pairFromPlayers"), extract(reader, "pairOf")].join("\n\n");
    let openTip = null;
    const tokens = () => {
      const out = [];
      (function walk(panel) {
        if (!panel || panel.visible === false) return;
        if (panel.paneltype === "Label") {
          const text = String(panel.text || "").replace(/\s+/g, " ").trim();
          if (text) out.push(text);
        }
        for (const kid of panel.Children()) walk(kid);
      })(openTip);
      return out;
    };
    const api = new Function("tooltip", "tipTokens", "say", "DUMP",
      code + "\nreturn { tipStructure, readTip, colourMapFor, playerOf, columnTotals, fault: function () { return tipFault; }," +
        " use: function () { return tipUse; } };")(
      () => openTip, tokens, () => {}, false);

    // A fake panel of the dumped shape: id, optional text, optional inline colour, children, and the two calls the walker
    // makes on it. A Label is a paneltype, as Panorama has it; nothing else is typed.
    const fake = (spec) => ({
      id: spec.id || "",
      paneltype: spec.label ? "Label" : "Panel",
      text: spec.text,
      visible: spec.visible === undefined ? true : spec.visible,
      style: { backgroundColor: spec.colour || "" },
      heroid: spec.heroid,
      IsValid: () => true,
      Children: () => spec.children || [],
      FindChildTraverse: (target) => {
        for (const kid of spec.children || []) {
          if (kid.id === target) return kid;
          const deep = kid.FindChildTraverse(target);
          if (deep) return deep;
        }
        return null;
      }
    });
    const text = (word) => fake({ label: true, text: word });
    const bar = (colour) => fake({ id: "ColorBar", colour: colour });
    const hero = (id) => fake({ id: "HeroImage", heroid: id });
    const playerRow = (colour, value, pct) => fake({ children: [bar(colour), hero(0), text(value), text(pct)] });
    const clockRow = (word) => fake({ children: [text(word)] });
    const tooltipOf = (kids) => fake({ id: "PostGameGraphTooltip",
      children: [fake({ id: "TopArrow", children: [fake({ id: "LeftArrow" }),
        fake({ id: "Contents", children: kids })] })] });

    const RED = "RGB(194, 46, 46)", BLUE = "RGB(46, 92, 194)", GREEN = "RGB(1, 2, 3)";
    openTip = tooltipOf([clockRow("52:44"), playerRow(RED, "75,378", "10%"), playerRow(BLUE, "74,531", "10%"),
      playerRow(GREEN, "50,195", "7%")]);
    const read = api.readTip();
    assert.ok(read, "the walker must read the client's own shape: " + api.fault());
    assert.strictEqual(read.time, 52 * 60 + 44, "the clock comes from the clock row, which is one text");
    assert.deepStrictEqual(read.rows.map((row) => row.value), [75378, 74531, 50195], "value from each row's first number");
    assert.deepStrictEqual(read.rows.map((row) => row.pct), [10, 10, 7]);
    assert.deepStrictEqual(read.rows.map((row) => row.color), [RED, BLUE, GREEN], "the colour is the row's identity");
    assert.strictEqual(read.rows[0].name, "", "and there is no name to read: that absence is §46");
    assert.strictEqual(api.use().structure, 1, "the structural reader answered, and the pass can say so");
    console.log("dump: the tooltip walker");
    console.log("  ok  3 rows read from the dumped shape with their colours, 52:44 from the clock row, no name invented");

    // THE COLOUR MAP, from the scoreboard rows `readRow` now records a colour on.
    const match = { id: "155574694", teams: [
      { rows: [{ colour: RED, personaname: "a" }, { colour: BLUE, personaname: "b" }], totals: { stats: { souls: 200000 } } },
      { rows: [{ colour: GREEN, personaname: "c" }], totals: { stats: { souls: 100000 } } }
    ] };
    const map = api.colourMapFor(match);
    assert.strictEqual(map.named, 3, "three colours named from three scoreboard rows");
    assert.deepStrictEqual([map.by[RED].team, map.by[BLUE].team, map.by[GREEN].team], [0, 0, 1],
      "and each colour carries the team its own scoreboard row sits on");
    const totals = [200000, 100000];
    const column = api.columnTotals(read, map, match, totals, false);
    assert.deepStrictEqual(column.pair, [75378 + 74531, 50195], "the column is summed through those players' teams");
    assert.strictEqual(column.how, "colours");
    console.log("  ok  colours -> players -> teams, once per match, and a column adds up through them");

    // THE OMISSION THAT BROKE THE OLD PARSE: a player on zero is not in the tooltip at all.
    openTip = tooltipOf([clockRow("10:00"), playerRow(RED, "2,000", "100%")]);
    assert.deepStrictEqual(api.columnTotals(api.readTip(), map, match, totals, false).pair, [2000, 0],
      "one row is a whole column: the others are zero and left out");

    // AND THE REFUSALS, each with the reason the pass will quote.
    openTip = tooltipOf([clockRow("39:33"), playerRow(RED, "1,000", "50%"), playerRow("RGB(9, 9, 9)", "1,000", "50%")]);
    const stranger = api.columnTotals(api.readTip(), map, match, totals, false);
    assert.strictEqual(stranger.pair, null, "a colour no player has still drops the column when no route answers");
    // The colour route now falls through to the pair and name routes before dropping, so the quoted reason is the
    // last route's — "names" here, not "colour" (capture side fallthrough, 2026-12-18).
    assert.strictEqual(stranger.why, "names");
    const twins = api.colourMapFor({ id: "2", teams: [{ rows: [{ colour: RED }, { colour: RED }], totals: {} },
      { rows: [{ colour: BLUE }], totals: {} }] });
    assert.strictEqual(twins.by[RED].twin, true, "two players on one colour are marked, not guessed between");
    assert.strictEqual(api.columnTotals(read, twins, match, totals, false).pair, null, "and the column is dropped");
    openTip = tooltipOf([clockRow("05:00"), playerRow(RED, "1,000", "100%"),
      fake({ children: [bar(BLUE), hero(0), text("n/a")] })]);
    assert.strictEqual(api.tipStructure(), null, "a row with no number is refused, never summed as zero");
    assert.ok(/no number/.test(api.fault()), "and the reason is kept: " + api.fault());
    console.log("  ok  an unknown colour, a shared colour and an unnumbered row all drop the read and say why");

    // THE TEAM VIEW: two rows, names, no colours — the pair rule still answers, unchanged.
    openTip = tooltipOf([clockRow("39:33"),
      fake({ children: [text("The Amber Hand"), text("200,000"), text("(67%)")] }),
      fake({ children: [text("The Hidden King"), text("100,000"), text("(33%)")] })]);
    const teamRead = api.readTip();
    assert.deepStrictEqual(teamRead.rows.map((row) => row.name), ["The Amber Hand", "The Hidden King"]);
    const teamColumn = api.columnTotals(teamRead, map, match, totals, true);
    assert.strictEqual(teamColumn.how, "pair", "no colours, so the pairing answers: " + teamColumn.how);
    assert.deepStrictEqual(teamColumn.pair, totals);

    // THE FALLBACK, and that the log can name it: a tooltip with no bar and no hero goes to the token parse.
    openTip = fake({ id: "PostGameGraphTooltip", children: [text("27:51"), text("The Amber Hand"), text("171,451"),
      text("(50%)"), text("The Hidden King"), text("170,982"), text("(50%)")] });
    const textBefore = api.use().text;
    const asTokens = api.readTip();
    assert.strictEqual(asTokens.rows.length, 2, "the token parse still reads a client whose rows carry text");
    assert.strictEqual(api.use().text, textBefore + 1, "and it is counted, so the pass says which reader answered");
    assert.strictEqual(asTokens.rows[0].color, "", "its rows carry no colour, so they can only be paired by name");

    // A PER-PLAYER TOOLTIP IS NAMED BY ITS COLOUR, then by the button that was pressed, and never by a sum.
    const buckets = (colour) => tooltipOf([clockRow("52:44"), fake({ children: (colour ? [bar(colour)] : [])
      .concat([text("Troopers"), text("500"), text("(50%)")]) })]);
    const button = (colour) => fake({ children: [fake({ id: "PlayerColor", colour: colour })] });
    openTip = buckets(BLUE);
    assert.strictEqual(api.playerOf(api.readTip(), button(RED), map).slot, map.by[BLUE].slot,
      "the row's own colour wins over the button's");
    openTip = buckets("");
    const byButton = api.playerOf(api.readTip(), button(BLUE), map);
    assert.strictEqual(byButton.how, "the pressed player button's #PlayerColor", "a colourless tooltip is named by the pick");
    assert.strictEqual(api.playerOf(api.readTip(), fake({ children: [] }), map), null,
      "no colour anywhere names nobody, so the read is dropped");
    assert.strictEqual(api.readTip().rows[0].name, "Troopers", "and a bucket row keeps its own text name");
    console.log("  ok  a per-player tooltip is named by row colour, else the pressed button, never by a summed total");
    console.log("");
  }

  console.log("all checks passed.");
}

main();
