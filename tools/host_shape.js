#!/usr/bin/env node
// =============================================================================
// tools/host_shape.js — the two measured rules about a runtime-loaded fragment,
// asserted so a later edit cannot quietly undo them.
//
// The merged build works like this: QOLLOCK owns the post-game page and includes
// `2d_poststats.js` from a pak *below* it; that script creates a panel and loads
// `layout/post_game/2d_host.xml` into it. Both halves of that sentence are rules
// this project paid for on 2026-12-13 and again on 2026-12-17:
//
//   1. a fragment loaded with `BLoadLayout` runs its `<styles>` and NEVER its
//      `<scripts>` — so a script list in the fragment would look authoritative
//      and do nothing;
//   2. `BLoadLayout` has to be called on a panel created for it, not on the page,
//      and a load that returns is not a mount.
//
// This is a shape check, not a behavioural one: it greps the layout and the
// script for the arrangement those rules require. The behaviour that needs the
// game (does the mount actually appear on screen) is a launch, and the log line
// is `[2DPS] the panels came up from this pak (merged build)`.
//
//     node tools/host_shape.js
// =============================================================================

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MOD = path.resolve(__dirname, "..");
const HOST = path.join(MOD, "panorama/layout/post_game/2d_host.xml");
const PAGE = path.join(MOD, "panorama/layout/post_game/citadel_db_page_post_game_new.xml");
const SCRIPT = path.join(MOD, "panorama/scripts/post_game/2d_poststats.js");

let failed = 0;
const ok = (what) => console.log("  ok  " + what);
const bad = (what, why) => { failed++; console.log("  FAIL " + what + "\n       " + why); };

// Comments are stripped before every structural check: the fragment explains these rules in its own comments, and a
// check that read its own documentation as markup would fail on the good file and pass on a bad one.
const stripComments = (xml) => xml.replace(/<!--[\s\S]*?-->/g, "");

const host = stripComments(fs.readFileSync(HOST, "utf8"));
const page = fs.readFileSync(PAGE, "utf8");
const script = fs.readFileSync(SCRIPT, "utf8");

console.log("fragment:");
// Rule 1. A `<scripts>` block here is the one that would silently do nothing.
if (/<scripts>/.test(host)) bad("no <scripts> block in the fragment", "a runtime-loaded fragment never runs its scripts");
else ok("no <scripts> block (a fragment's scripts never run)");

if (/2d_poststats\.vcss/.test(host)) ok("the fragment includes the sheet itself (styles do apply)");
else bad("the fragment includes the sheet", "a fragment's styles apply only if it includes them itself");

if (/class="PSHost"/.test(host)) ok("the mount host is styled by class, not id (a layout root may not carry an id)");
else bad("the mount host is styled by class", "resourcecompiler refuses a layout root with an id");

console.log("page (standalone shape):");
if (/2d_poststats\.vjs_c/.test(page) && /<Panel id="PSOpen"/.test(page)) ok("the standalone page declares the panels and the script itself");
else bad("the standalone page declares panels and script", "installing this mod alone must not depend on the mount");

console.log("script:");
if (/BLoadLayout\(HOST_COMPILED/.test(script)) ok("it loads the fragment by its compiled name");
else bad("loads the fragment by its compiled name", "a pak carries _c names; a bare .xml resolves to nothing here");

if (/\$\.CreatePanel\(\"Panel\", root, \"PS2DHost\"/.test(script)) ok("it calls BLoadLayout on a panel created for it, not on the page");
else bad("BLoadLayout on a created panel", "loading into the page root returns without mounting anything (measured)");

if (/find\(\"PSOpen\"\)/.test(script)) ok("it checks that the panels really appeared before saying so");
else bad("checks PSOpen after the load", "a load that returns is not a mount");

console.log(failed ? `\n${failed} problem(s)` : "\nall checks passed.");
process.exit(failed ? 1 : 0);
