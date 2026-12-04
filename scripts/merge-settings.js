#!/usr/bin/env node
// Merge token-saver settings into a Claude Code settings.json without clobbering anything else.
// Usage: node merge-settings.js <settings.json path> <statusline.js path> [compactWindow]
const fs = require('fs');

const [, , settingsPath, statusScript, windowArg] = process.argv;
if (!settingsPath || !statusScript) {
  console.error('usage: node merge-settings.js <settings.json> <statusline.js> [compactWindow]');
  process.exit(2);
}
// Forward slashes work in both Git Bash and PowerShell, which is what Claude Code uses on Windows.
const statusCommand = `node "${statusScript.replace(/\\/g, '/')}"`;
const DEFAULT_WINDOW = 250000;
const OLD_DEFAULT_WINDOW = 200000; // default of earlier versions; upgraded on re-install
const WINDOW = Number(windowArg) || DEFAULT_WINDOW;

let s = {};
if (fs.existsSync(settingsPath)) {
  const text = fs.readFileSync(settingsPath, 'utf8').replace(/^﻿/, '');
  try {
    s = text.trim() ? JSON.parse(text) : {};
  } catch (e) {
    console.error(`settings.json is not valid JSON, refusing to touch it: ${e.message}`);
    process.exit(1);
  }
}

const changes = [];

// 1. Compact earlier (default 250K; Claude Code minimum is 100K).
// An explicit window sets the value exactly (raise or lower). Without one, the first install
// lowers values above the 250K default, and later re-installs leave the window alone, so a
// re-install never undoes a value you chose with -CompactWindow or /autocompact. The one
// exception: a re-install raises the old 200K default to the new default.
const EXPLICIT = Boolean(windowArg);
const installedBefore = Object.values(s.hooks || {}).some((groups) => Array.isArray(groups) &&
  groups.some((g) => (g.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes('status-hook.js'))));
const needs = (v) => typeof v === 'number' && (EXPLICIT ? v !== WINDOW
  : installedBefore ? v === OLD_DEFAULT_WINDOW && WINDOW !== OLD_DEFAULT_WINDOW : v > WINDOW);
if (typeof s.autoCompactWindow !== 'number' || needs(s.autoCompactWindow)) {
  changes.push(`autoCompactWindow: ${JSON.stringify(s.autoCompactWindow)} -> ${WINDOW}`);
  s.autoCompactWindow = WINDOW;
}
// Per-model values override the top-level one, so bring numeric ones in line too.
for (const [model, cfg] of Object.entries(s.modelSettings || {})) {
  if (cfg && needs(cfg.autoCompactWindow)) {
    changes.push(`modelSettings.${model}.autoCompactWindow: ${cfg.autoCompactWindow} -> ${WINDOW}`);
    cfg.autoCompactWindow = WINDOW;
  } else if (cfg && cfg.autoCompactWindow === 'auto') {
    changes.push(`note: modelSettings.${model}.autoCompactWindow is "auto" and overrides the top-level value; left as is`);
  }
}

// 2. Workflows off (its tool is part of every session's fixed overhead). An explicit
//    "enableWorkflows": true is left alone.
if (s.enableWorkflows === undefined) {
  s.enableWorkflows = false;
  changes.push('enableWorkflows: false');
} else if (s.enableWorkflows === true) {
  changes.push('note: enableWorkflows is true; left as is');
}

// 3. Status line (only if none is configured yet, so a custom one is never replaced).
if (!s.statusLine) {
  s.statusLine = { type: 'command', command: statusCommand };
  changes.push(`statusLine: added (${statusCommand})`);
} else if (s.statusLine.command !== statusCommand) {
  changes.push('note: a different statusLine already exists; left as is');
}

// 4. Hooks (one script, four events), each added once:
//    UserPromptSubmit: status at the top of replies + compact advice
//    PostToolUse:      mid-turn context check that asks for a focus note
//    PreCompact:       hands that note to the summarizer as compaction instructions
//    SessionStart:     matcher "compact", re-injects that note after a compaction
const hookScript = statusScript.replace(/statusline\.js$/, 'hooks/status-hook.js').replace(/\\/g, '/');
const hookCommand = `node "${hookScript}"`;
s.hooks = s.hooks || {};
const events = [['UserPromptSubmit', null], ['PostToolUse', null], ['PreCompact', null], ['SessionStart', 'compact']];
for (const [event, matcher] of events) {
  s.hooks[event] = s.hooks[event] || [];
  const already = s.hooks[event].some((group) =>
    (group.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes('status-hook.js')));
  if (already) continue;
  const group = { hooks: [{ type: 'command', command: hookCommand, timeout: 10 }] };
  if (matcher) group.matcher = matcher;
  s.hooks[event].push(group);
  changes.push(`hooks.${event}${matcher ? ` (matcher "${matcher}")` : ''}: added (${hookCommand})`);
}

fs.writeFileSync(settingsPath, JSON.stringify(s, null, 2) + '\n', 'utf8');
console.log(changes.length ? changes.map((c) => '  ' + c).join('\n') : '  settings already up to date');
