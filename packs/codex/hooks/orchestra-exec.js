#!/usr/bin/env node
/**
 * Orchestra cross-vendor EXECUTION runner (the OPTIONAL executor engine).
 *
 * Drives an OpenAI model through the Codex CLI to CARRY OUT a work order —
 * edits, commands, builds, tests — in the project working tree. The default
 * ladder's Claude executors are `executor-mechanical` (Sonnet),
 * `executor-mechanical-haiku` (Haiku 5.5) and `executor-bounded` (Sonnet 5.5), `executor` (Opus medium, the default) and
 * `executor-heavy` / `-xhigh` (Opus high / xhigh). This engine's `principal`
 * profile (GPT-6.2 Astra) is the top rung of that ladder; its other profiles
 * (Sol, Luna) are user request only, Sol also when `executorEngine` selects
 * the Codex lane. Never routine work unless `executorEngine`, or an
 * in-conversation instruction for one session or order, makes the Codex lane
 * the executor lane.
 *
 * Three profiles, selected by `--profile` and nothing else:
 *
 *   heavy      (default)   GPT-6.2 Sol at high effort
 *   principal              GPT-6.2 Astra at xhigh effort
 *   luna                   GPT-6 Luna at xhigh effort (user request only)
 *
 * The rungs differ ONLY in model and effort — same sandbox, same idle
 * precheck, same tree audit, same one-attempt law, same report contract, and
 * each reads its own env vars and config keys. A run that names no profile
 * behaves exactly as this file did before the principal rung existed; `luna`
 * is reached only by naming it.
 *
 * The `executor-codex-heavy`, `executor-codex-principal` and
 * `executor-codex-luna` subagents (thin Claude launchers) invoke this. The Director itself cannot — the guard
 * blocks its Bash — so execution stays delegated.
 *
 * Usage:
 *   node orchestra-exec.js --work-order <file> \
 *     [--profile heavy|principal|luna] [--model <id>] [--effort <level>] \
 *     [--timeout-ms <n>] [--forbid <cmd>]... [--cd <dir>] [--no-probe] \
 *     [--kill-survivors | --preserve-survivors]
 *
 * The work-order file is plain text the launcher wrote verbatim from what the
 * Director handed it: goal, exact scope, constraints, context, and the report
 * format. The engine gets the order, the Orchestra executor law, and the live
 * tree, and its edits ARE the deliverable.
 *
 * ------------------------------------------------------- WHICH TREE IT WRITES
 *
 * The LIVE working tree (CLAUDE_PROJECT_DIR, or --cd for a Director-prepared
 * isolated worktree). Unlike the review runner there is no pinned mode: an
 * executor's whole purpose is to mutate the tree the session is working in.
 * Two consequences the runner enforces mechanically:
 *
 *   IDLE PRECHECK — the tree is sampled twice before launch and the run is
 *   refused if it moved in between. Two agents writing one tree interleave
 *   into a state neither of them produced.
 *
 *   TREE AUDIT — the tree is fingerprinted before and after, and every path
 *   that changed during the run is listed in the report (generated build/
 *   engine churn counted separately, same allowlist as the review runner's
 *   integrity check). The engine's CHANGES section is a claim; the audit is
 *   the measurement the Director and the reviewer can hold it against. It is
 *   computed IN-PROCESS from the runner's own snapshots — never from session
 *   artifacts — and stamped with the run nonce, so it cannot be replayed.
 *
 *   PROCESS CENSUS — the whole Codex invocation runs inside a kill group the
 *   RUNNER owns (a Windows Job object with KILL_ON_JOB_CLOSE and no
 *   BREAKAWAY_OK; a POSIX process group elsewhere), so no process tree an
 *   order started can outlive the order. Every run ends with a census of what
 *   survived the engine — by PID, image name and creation time — and, with
 *   reaping on (the default), kills it. See the PROCESS CENSUS section below
 *   and `orchestra-jobrun.js`.
 *
 *   REPORT INTEGRITY — every run generates a fresh nonce, injects it into the
 *   brief, and requires the engine to echo it on a final REPORT INTEGRITY
 *   line. A report without the echo (a resumed session, a replayed artifact,
 *   a stale buffer — the 2026-08-19 field incident), or a report whose
 *   CHANGES claims contradict an untouched-tree audit, is surfaced as
 *   STATUS: EXEC_UNAVAILABLE with the suspect text shown but labelled
 *   untrusted — never as STATUS: DONE. Resume-prone ORCHESTRA_EXEC_ARGS
 *   tokens (resume, --last, --continue) are refused before launch: every
 *   exec run is a fresh session by construction.
 *
 * ----------------------------------------------------------- PROCESS CENSUS
 *
 * Field evidence (2026-09-15, Codex 0.154.0, Windows): the Codex command
 * runner calls `preserve_descendants()` on the non-timeout root-exit branch
 * (`windows-sandbox-rs/src/bin/command_runner/win.rs`) and its PTY job helper
 * (`utils/pty/src/win/job.rs`) strips `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so
 * any child still running when a shell command returns OUTLIVES the run. An
 * order that launched `Godot_v4.6.3-stable_win64_console.exe --headless` and
 * returned left the engine running forever under the sandbox identity, and
 * every quiet-machine benchmark gate on the project stayed blocked until
 * somebody found it by hand. It is not an administrator problem — the owner
 * account can terminate those processes; `windows.sandbox = "elevated"`
 * describes admin-approved sandbox SETUP, not the orphan's privileges.
 *
 * So the runner owns the kill group, not the project and not the order's
 * prose. `orchestra-jobrun.js` supervises the engine invocation, terminates
 * the group on timeout, cancellation, a vanished launcher (a TaskStop) or a
 * crash, and on normal completion enumerates the group plus the parent/child
 * table and reaps anything still alive that is not the engine itself. What it
 * found lands in the report as a PROCESS CENSUS block — `SURVIVORS: none`, or
 * the PIDs with image names and creation times — so a Director sees orphans
 * without dispatching a scout.
 *
 * `--preserve-survivors` opts out of the reaping (the census still runs, and
 * the header says which mode was in force). It exists for an order that is
 * deliberately starting a long-lived service; it is never the default,
 * because a lane whose orphans are somebody else's problem is how the field
 * failure happened.
 *
 * ------------------------------------------------------------------ NO RETRY
 *
 * The review runner retries a flaky engine in a fresh checkout because a
 * review is idempotent — reading the same commit twice is the same review.
 * EXECUTION IS NOT: a half-dead engine may have half-edited the tree, and a
 * blind second attempt starts from a state the work order never described.
 * So this runner makes exactly ONE attempt. On failure it prints
 * STATUS: EXEC_UNAVAILABLE with full attribution (who killed the engine, how
 * long it ran against its cap, what it last wrote) plus the tree audit of
 * whatever the dead attempt left behind — and the Director decides: clean up
 * and re-dispatch, or route the order to a Claude executor.
 *
 * Output: a self-contained report on stdout — the engine's own final message,
 * which the brief requires in the Orchestra executor format (STATUS / CHANGES
 * / VERIFICATION / DEVIATIONS / CONCERNS), plus the runner's TREE AUDIT. The
 * launcher relays it verbatim. On any engine failure it prints a
 * STATUS: EXEC_UNAVAILABLE block instead of a fake report — an order that was
 * not carried out must never read as done. Exit code is always 0: the status
 * lives in the STATUS line, which is what the launcher and Director read.
 *
 * ---------------------------------------------------------------- ENVIRONMENT
 *
 * Settings resolve in this order, most specific first:
 *   explicit CLI flag  >  environment variable  >  .claude/orchestra.json
 *   ("codex" key)  >  built-in default.
 *
 * Project config (.claude/orchestra.json) is the durable place for these — a
 * work order saying "use a 30-minute timeout" is prose, and prose configures
 * nothing:
 *
 *   { "codex": {
 *       "execHeavyModel": "gpt-6.2-sol",
 *       "execHeavyEffort": "high",
 *       "execPrincipalModel": "gpt-6.2-astra",
 *       "execPrincipalEffort": "xhigh",
 *       "execLunaModel": "gpt-6-luna",
 *       "execLunaEffort": "xhigh",
 *       "execTimeoutMs": 7200000,
 *       "execSandbox": "workspace-write",
 *       "execKillSurvivors": true,
 *       "idleMs": 1500,
 *       "gitConfigIsolation": true,
 *       "doNotRun": ["godot"],
 *       "authProbe": true,
 *       "probeTimeoutMs": 180000,
 *       "helpersDir": "/path/to/known-good-codex-helpers",
 *       "integrityIgnore": ["*.import", ".godot/"],
 *       "integrityIgnoreDefaults": true
 *   } }
 *
 * (idleMs, gitConfigIsolation, doNotRun, authProbe, probeTimeoutMs,
 * helpersDir, and the integrity-ignore keys are SHARED with the review
 * runner — one Codex install, one set of machine facts.)
 *
 *   ORCHESTRA_EXEC_HEAVY_MODEL  Heavy-rung model (default gpt-6.2-sol).
 *   ORCHESTRA_EXEC_HEAVY_EFFORT Heavy-rung reasoning effort (default high —
 *                               the exceptional-order executor exists to
 *                               converge in one round; passed to codex as
 *                               `-c model_reasoning_effort=<v>`).
 *   ORCHESTRA_EXEC_PRINCIPAL_MODEL
 *                               Principal-rung model (default gpt-6.2-astra).
 *   ORCHESTRA_EXEC_PRINCIPAL_EFFORT
 *                               Principal-rung reasoning effort (default
 *                               xhigh; Astra's ladder is
 *                               low|medium|high|xhigh|max, with no `none`).
 *   ORCHESTRA_EXEC_LUNA_MODEL   Luna-rung model (default gpt-6-luna; the rung
 *                               is user request only).
 *   ORCHESTRA_EXEC_LUNA_EFFORT  Luna-rung reasoning effort (default xhigh).
 *                               Only the SELECTED profile reads its own pair;
 *                               the other rungs' vars are ignored entirely.
 *   ORCHESTRA_EXEC_TIMEOUT_MS   Max wall-clock for the run (default 7200000 —
 *                               two hours). Execution runs the project's
 *                               verification, so budget it like a build+suite,
 *                               not like a chat. The default is ~4x the 29.5-
 *                               31.1 minute mean the field ledger measured for
 *                               the comparable executor rungs: this lane is
 *                               never auto-retried, so a cap that fires costs
 *                               the whole order and leaves a half-edited tree.
 *   ORCHESTRA_EXEC_SANDBOX      Codex sandbox: workspace-write (default — an
 *                               executor that cannot write is not an executor)
 *                               or read-only (dry-run; the runner warns that
 *                               no edit can land).
 *   ORCHESTRA_EXEC_IDLE_MS      Idle-precheck settle window (default 1500; 0
 *                               disables). Executing into a tree another agent
 *                               is still writing interleaves two changes.
 *   ORCHESTRA_EXEC_GIT_ISOLATION
 *                               1 (default) runs every git the run touches
 *                               against a scratch global config (a sandboxed
 *                               process often cannot read the real one, and
 *                               git then warns on every command). The scratch
 *                               config carries a COPY of the user's real
 *                               global config (credential helpers, LFS
 *                               filters, URL rewrites — read by the runner,
 *                               never opened by the sandbox) plus explicit
 *                               user.name/user.email and filter.lfs.* copies,
 *                               so an order that says "commit" still can and
 *                               an LFS-tracked tree does not read as
 *                               modified. 0 disables.
 *   ORCHESTRA_EXEC_MCP          strip (default) disables every MCP server Codex
 *                               loads, every plugin, and the Codex apps
 *                               connector, for the engine child — an
 *                               executor that can delegate to a same-vendor
 *                               MCP or push through a GitHub connector is
 *                               neither cross-vendor nor sandboxed. inherit
 *                               leaves the engine's MCP config alone.
 *                               ("codex": { "engineMcp": "strip"|"inherit" })
 *   ORCHESTRA_EXEC_KILL_SURVIVORS
 *                               1 (default) kills every process that outlived
 *                               the engine; 0 is --preserve-survivors. The
 *                               census runs either way.
 *                               ("codex": { "execKillSurvivors": false })
 *   ORCHESTRA_JOBRUN            off disables process supervision entirely —
 *                               no kill group, no census. Shared with the
 *                               review and cross-plan lanes, recorded in
 *                               every report header, and never a default: a
 *                               guarantee that silently stopped applying is
 *                               worse than one never claimed.
 *   ORCHESTRA_EXEC_PROBE        1 (default) runs a cheap `codex exec` echo
 *                               before the real attempt. 0 disables.
 *   ORCHESTRA_EXEC_PROBE_TIMEOUT_MS
 *                               Cap for that probe (default 180000).
 *   ORCHESTRA_EXEC_ARGS         Extra args appended to `codex exec`,
 *                               space-split (escape hatch for flag drift).
 *   ORCHESTRA_CODEX_HELPERS     Directory of known-good files mirrored into
 *                               the Codex install before the run (shared with
 *                               the review runner).
 *   CODEX_BIN                   Codex executable (default "codex"). Resolved
 *                               to its REAL path before launching — a symlink
 *                               or Windows junction breaks Codex's own
 *                               sibling-file resolution.
 *   CLAUDE_PROJECT_DIR          Project root the engine executes in
 *                               (default: cwd).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { boundedDiagnostic, boundedDiagnosticLines } = require('./orchestra-redact');
// FIX (field, 2026-09-07): shares the review runner's codex-package.json
// manifest reader, so this runner's restoreHelpers() (below) knows what the
// install's own manifest already carries before copying a helpersDir entry
// over it. See orchestra-install.js for the failure this closes.
const { packagedResourceDirs, carriedByPackage, runtimeWalkStandIn, withStandIn } = require('./orchestra-install');
// The kill group around the engine invocation. Shared by all three Codex-lane
// runners so the guarantee, the census wording and the receipt shape cannot
// drift between them.
const jobrun = require('./orchestra-jobrun');

// Per-run report-integrity token, generated before anything else so every
// output path — success, failure, early refusal — can carry it. The brief
// requires the engine to echo it on a REPORT INTEGRITY line; a report that
// does not carry it did not come from the session this runner just launched
// (a resumed thread, a replayed artifact, a stale buffer — the 2026-08-19
// field incident relayed a weeks-old report, with matching stale audit, as a
// fresh STATUS: DONE), and the runner refuses to relay it as one.
const RUN_NONCE = crypto.randomBytes(8).toString('hex');

// ------------------------------------------------------------------ config

// Same allowlist as the review runner's integrity check: the churn a run that
// builds and tests is EXPECTED to produce, kept out of the audit's headline so
// the paths that matter — the actual edits — stay readable.
const DEFAULT_INTEGRITY_IGNORE = [
  // engines / asset importers
  '.godot/', '*.import', '.import/', '.mono/', '.godot-*/', 'Library/', 'Temp/',
  // language + package caches
  'node_modules/', '.venv/', 'venv/', '__pycache__/', '*.pyc', '.pytest_cache/',
  '.mypy_cache/', '.ruff_cache/', '.tox/', '.gradle/', '.m2/', '.cargo/',
  // build outputs and test artifacts
  'target/', 'build/', 'dist/', 'out/', 'obj/', '.next/', '.nuxt/', '.turbo/',
  '.cache/', 'coverage/', '.coverage', '.nyc_output/', '*.log', '*.tmp',
];

// The Codex executor rungs. Three named PROFILES, each with its own model,
// effort, env vars and config keys — nothing else about the run differs, and
// there is no effort ladder to select inside a profile (the removed `--tier`
// flag was exactly that, and is not coming back).
//
//   heavy     GPT-6.2 Sol at high       — the exceptional-order rung
//   principal GPT-6.2 Astra at xhigh    — the rung above it
//   luna      GPT-6 Luna at xhigh     — a lighter cross-vendor executor, user
//                                       request only: reached solely by naming
//                                       it, never by default or substitution
//
// `heavy` is the default, so a run that names no profile behaves exactly as
// it did before the principal rung existed, down to the config keys it reads.
// (The luna keys are deliberately not `execLight*`: the installer scrubs
// `codex.execLightModel` as a deprecated 2.0 key.)
const EXEC_PROFILES = {
  heavy: {
    model: 'gpt-6.2-sol',
    effort: 'high',
    modelEnv: 'ORCHESTRA_EXEC_HEAVY_MODEL',
    effortEnv: 'ORCHESTRA_EXEC_HEAVY_EFFORT',
    modelKey: 'execHeavyModel',
    effortKey: 'execHeavyEffort',
  },
  principal: {
    model: 'gpt-6.2-astra',
    effort: 'xhigh',
    modelEnv: 'ORCHESTRA_EXEC_PRINCIPAL_MODEL',
    effortEnv: 'ORCHESTRA_EXEC_PRINCIPAL_EFFORT',
    modelKey: 'execPrincipalModel',
    effortKey: 'execPrincipalEffort',
  },
  luna: {
    model: 'gpt-6-luna',
    effort: 'xhigh',
    modelEnv: 'ORCHESTRA_EXEC_LUNA_MODEL',
    effortEnv: 'ORCHESTRA_EXEC_LUNA_EFFORT',
    modelKey: 'execLunaModel',
    effortKey: 'execLunaEffort',
  },
};
const DEFAULT_PROFILE = 'heavy';

// The wall-clock cap for one execution run.
//
// Set from the field ledger, not from a guess about how long work "should"
// take. The 2026-09-05 Tug campaign record (plans/field-evidence-tug-review-
// rounds-2026-09-05.md) measured the comparable executor rungs over 59
// completions: `executor-heavy` averaged 29.5 minutes and
// `executor-heavy-xhigh` 31.1. The old 1800000 default was therefore set at
// roughly the MEAN of the population it caps — about half of a like
// distribution runs past it — and a cap that fires on half its runs is not a
// safety net, it is a coin flip.
//
// Two facts make this lane the one that can least afford that. Execution is
// never auto-retried (a half-dead engine may have half-edited the tree), so a
// timeout costs the whole order AND leaves debris the Director must clean up
// before re-dispatching. And an exec order runs the project's verification, so
// its cost is a build plus a suite on top of the model's own thinking — in a
// Godot project the cold asset import alone is 9-10 minutes.
//
// 7200000 is ~4x that measured mean. Agent wall-clock is long-tailed rather
// than normal, so a multiple of the mean is the honest way to buy the far tail
// here; this one puts the cap well past the 99th percentile of everything the
// ledger recorded, leaving only genuinely stuck runs to hit it.
const EXEC_TIMEOUT_MS = 7200000;

// Seeded from env + defaults so the early-failure paths can already print a
// truthful header; main() layers project config and CLI flags over it.
const CONFIG = {
  profile: DEFAULT_PROFILE,
  model: '',
  modelSource: 'default',
  effort: '',
  effortSource: 'default',
  sandbox: (process.env.ORCHESTRA_EXEC_SANDBOX || 'workspace-write').trim(),
  timeoutMs: parseInt(process.env.ORCHESTRA_EXEC_TIMEOUT_MS || '', 10) || EXEC_TIMEOUT_MS,
  timeoutSource: process.env.ORCHESTRA_EXEC_TIMEOUT_MS ? 'env' : 'default',
  idleMs: intOr(process.env.ORCHESTRA_EXEC_IDLE_MS, 1500),
  helpersDir: (process.env.ORCHESTRA_CODEX_HELPERS || '').trim(),
  extraArgs: (process.env.ORCHESTRA_EXEC_ARGS || '').trim(),
  bin: (process.env.CODEX_BIN || 'codex').trim(),
  resolvedBin: '',
  // Directory the resolved binary lives in, prepended to the engine's PATH —
  // some Codex helpers are resolved by NAME rather than relative to the
  // binary. See childEnv().
  installDir: '',
  // openai/codex#46388 workaround, or null — see orchestra-install.js's
  // runtimeWalkStandIn. Applied to engine launches only (engineEnv()).
  standIn: null,
  projectDir: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
  execDir: '',
  execDirLabel: '',
  forbidden: [],
  gitIsolation: process.env.ORCHESTRA_EXEC_GIT_ISOLATION !== '0',
  engineMcp: (process.env.ORCHESTRA_EXEC_MCP || '').trim().toLowerCase(),
  mcpLabel: '',
  mcpArgs: [],
  probe: process.env.ORCHESTRA_EXEC_PROBE !== '0',
  killSurvivors: process.env.ORCHESTRA_EXEC_KILL_SURVIVORS !== '0',
  killSurvivorsSource: process.env.ORCHESTRA_EXEC_KILL_SURVIVORS ? 'env' : 'default',
  // Supervision itself, not the reaping policy. Off means no kill group and no
  // census — the only configuration in which this lane can leave an orphan.
  supervise: (process.env.ORCHESTRA_JOBRUN || '').trim().toLowerCase() !== 'off',
  probeTimeoutMs: intOr(process.env.ORCHESTRA_EXEC_PROBE_TIMEOUT_MS, 180000),
  integrityIgnore: [],
  integrityIgnoreDefaults: true,
};

function intOr(raw, fallback) {
  const n = parseInt(raw == null ? '' : String(raw), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// ------------------------------------------------------------------ helpers

function parseArgs(argv) {
  const out = { forbid: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--work-order') out.workOrder = argv[++i];
    else if (a === '--profile') out.profile = argv[++i];
    else if (a === '--model') out.model = argv[++i];
    else if (a === '--effort') out.effort = argv[++i];
    else if (a === '--timeout-ms') out.timeoutMs = argv[++i];
    else if (a === '--forbid') out.forbid.push(argv[++i]);
    else if (a === '--cd') out.cd = argv[++i];
    else if (a === '--no-probe') out.noProbe = true;
    else if (a === '--kill-survivors') out.killSurvivors = true;
    else if (a === '--preserve-survivors') out.killSurvivors = false;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function readFileOr(file, fallback) {
  if (!file) return fallback;
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (_) {
    return fallback;
  }
}

function tail(text, n) {
  return boundedDiagnosticLines(text, n);
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((s) => typeof s === 'string' && s.trim()) : [];
}

// FIX (Sol review round 4, 2026-09-08): `replace(/\s+$/, '')` here for the
// same reason it left printReport — it restarts `\s+` at every position of an
// INTERIOR whitespace run before backtracking off the anchor, and this one is
// reached with engine text that has NOT been length-bounded yet: the
// integrity-failure detail indents the raw CHANGES claims before
// `boundedDiagnostic` ever sees them, so a claim carrying a 400,000-space run
// delayed the EXEC_UNAVAILABLE report — the one report that exists to hand the
// Director an already-measured tree audit promptly — by over a minute.
// `trimEnd` is linear and strips exactly the same characters: its
// WhiteSpace + LineTerminator set and the regex `\s` class agree on every code
// point.
function indent(text, pad) {
  if (!text) return '';
  return String(text)
    .trimEnd()
    .split('\n')
    .map((l) => pad + l)
    .join('\n');
}

function ms(n) {
  return n >= 10000 ? Math.round(n / 1000) + 's' : n + 'ms';
}

const SIGNAL_NAMES = {
  1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 4: 'SIGILL', 6: 'SIGABRT', 8: 'SIGFPE',
  9: 'SIGKILL', 11: 'SIGSEGV', 13: 'SIGPIPE', 14: 'SIGALRM', 15: 'SIGTERM',
  24: 'SIGXCPU', 25: 'SIGXFSZ', 31: 'SIGSYS',
};

// Same tiny glob as the review runner's integrity allowlist.
function globToRegExp(pattern) {
  const dirOnly = pattern.endsWith('/');
  const p = dirOnly ? pattern.slice(0, -1) : pattern;
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        re += '.*';
        i++;
      } else {
        re += '[^/]*';
      }
    } else if ('\\^$.|?+()[]{}'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('(^|/)' + re + (dirOnly ? '(/|$)' : '$'));
}

function matchesAny(rel, patterns) {
  const norm = String(rel).replace(/\\/g, '/');
  for (const pat of patterns) {
    try {
      if (globToRegExp(pat).test(norm)) return true;
    } catch (_) {
      /* a broken pattern never matches */
    }
  }
  return false;
}

// How the engine is actually launched — same cmd.exe routing as the review
// runner: node refuses to spawn `.cmd`/`.bat` directly (BatBadBut,
// CVE-2024-27980), and on Windows a `codex` installed through npm IS a `.cmd`
// shim. Split out from spawnEngine so the SUPERVISED launch path (below) makes
// exactly the same launch decision — a kill group around a differently-spelled
// command would be a kill group around the wrong process.
function engineLaunchSpec(bin, args) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(bin))) {
    const line = [bin]
      .concat(args)
      .map((a) => '"' + String(a).replace(/"/g, '""') + '"')
      .join(' ');
    return {
      bin: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', '"' + line + '"'],
      windowsVerbatimArguments: true,
    };
  }
  return { bin, args: args.slice(), windowsVerbatimArguments: false };
}

function spawnEngine(bin, args, opts) {
  const spec = engineLaunchSpec(bin, args);
  return spawnSync(
    spec.bin,
    spec.args,
    spec.windowsVerbatimArguments
      ? Object.assign({}, opts, { windowsVerbatimArguments: true })
      : opts
  );
}

// What the last supervised launch left behind. Module-level because EVERY
// output path — success, integrity failure, dead engine — must be able to
// print the census: an order that failed is exactly the order most likely to
// have abandoned a process.
const CENSUS = { attempted: false, receipt: null, disabled: false, why: '', error: '' };

// The engine invocation itself, inside a kill group this runner owns. The
// probe and `codex mcp list` stay unsupervised on purpose: both are bounded
// echoes that run no project command, and the orphan class this closes comes
// from the ORDER's own shell commands.
function spawnEngineSupervised(bin, args, opts) {
  CENSUS.attempted = true;
  if (!CONFIG.supervise) {
    CENSUS.disabled = true;
    CENSUS.why = 'ORCHESTRA_JOBRUN=off';
    return spawnEngine(bin, args, opts);
  }
  const spec = engineLaunchSpec(bin, args);
  const r = jobrun.superviseSync(
    spec.bin,
    spec.args,
    Object.assign({}, opts, { windowsVerbatimArguments: spec.windowsVerbatimArguments }),
    {
      receiptFile: path.join(SCRATCH.dir, 'jobrun.json'),
      deadlineMs: CONFIG.timeoutMs,
      killSurvivors: CONFIG.killSurvivors,
      token: RUN_NONCE,
      scratchDir: SCRATCH.dir,
    }
  );
  CENSUS.receipt = r.receipt || null;
  CENSUS.error = r.supervisionError || '';
  if (r.supervisionError) PREFLIGHT.push('process supervision: ' + r.supervisionError);
  return r;
}

function copyInto(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) copyInto(path.join(src, entry), path.join(dest, entry));
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  try {
    fs.chmodSync(dest, st.mode);
  } catch (_) {
    /* mode is best-effort (and meaningless on Windows) */
  }
}

function sleepSync(msec) {
  if (!(msec > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, msec);
}

// Notes about the SETTINGS themselves, surfaced in the header's PREFLIGHT.
// Same reason as the review runner: a file that exists and did not apply — bad
// JSON, or a codex key written one level too high — used to be indistinguishable
// from no config at all, and the run then used a default nobody chose.
const CONFIG_NOTES = [];

const CODEX_ONLY_KEYS = [
  'execTimeoutMs', 'execHeavyModel', 'execHeavyEffort',
  'execPrincipalModel', 'execPrincipalEffort', 'execLunaModel', 'execLunaEffort',
  'execSandbox', 'doNotRun', 'reviewModel', 'reviewTimeoutMs', 'reviewSandbox', 'helpersDir', 'gitConfigIsolation',
  'crossplanModel', 'crossplanEffort', 'engineMcp',
];

// Still fail-open — a missing or broken file means no project settings, never a
// dead run — but a setting that did not land now says so.
function loadProjectConfig(projectDir) {
  const file = path.join(projectDir, '.claude', 'orchestra.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code !== 'ENOENT') {
      CONFIG_NOTES.push(
        file + ' could not be read (' + (e.code || e.message) + ') — every project setting ' +
          'in it was IGNORED and built-in defaults applied'
      );
    }
    return {};
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    CONFIG_NOTES.push(
      file + ' is not valid JSON (' + ((e && e.message) || 'parse error') + ') — every ' +
        'project setting in it was IGNORED and built-in defaults applied'
    );
    return {};
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    CONFIG_NOTES.push(file + ' is not a JSON object — every project setting in it was IGNORED');
    return {};
  }
  const misplaced = CODEX_ONLY_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(cfg, k));
  if (misplaced.length) {
    CONFIG_NOTES.push(
      file + ': ' + misplaced.join(', ') + ' ' + (misplaced.length === 1 ? 'is' : 'are') +
        ' at the TOP LEVEL and therefore ignored — these belong under "codex": { ... }'
    );
  }
  return cfg;
}

function loadVerification(projectCfg) {
  const v = projectCfg && projectCfg.verification;
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

// ------------------------------------------------------ scratch and git env
//
// A small scratch directory per run — the isolated git config, the probe's
// output file, and the engine's final-message file. No worktrees: execution
// happens in the live tree by design.

const SCRATCH = { dir: '', gitConfigFile: '', torndown: false };

function makeScratchDir() {
  const roots = [os.tmpdir()];
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home) roots.push(home);
  const tried = [];
  for (const root of roots) {
    try {
      return { dir: fs.mkdtempSync(path.join(root, 'orchestra-exec-')), error: '' };
    } catch (e) {
      tried.push(root + ' (' + boundedDiagnostic((e && e.message) || e, 2000) + ')');
    }
  }
  return { dir: '', error: 'no writable scratch root — tried: ' + tried.join('; ') };
}

function teardownScratch() {
  if (SCRATCH.torndown || !SCRATCH.dir) return;
  SCRATCH.torndown = true;
  try {
    fs.rmSync(SCRATCH.dir, { recursive: true, force: true });
  } catch (_) {
    /* a leaked temp dir is a cosmetic loss, not a correctness one */
  }
}

// Git LFS registers its clean/smudge filters in the user's GLOBAL config
// (`git lfs install`). The include above carries them where the sandbox can
// read that file; this explicit copy is for where it cannot. Without the
// filters, every LFS-tracked file compares against its pointer and reads as
// MODIFIED — 15 untouched PNGs under docs/art/** looked dirty to Astra
// (field, 2026-09-06), which correctly refused a "clean tree" precondition.
function lfsFilterSection() {
  const lfs = spawnSync('git', ['config', '--global', '--get-regexp', '^filter\\.lfs\\.'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (lfs.status !== 0 || !lfs.stdout) return '';
  const entries = lfs.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const sp = l.indexOf(' ');
      const key = sp === -1 ? l : l.slice(0, sp);
      const val = sp === -1 ? '' : l.slice(sp + 1);
      const m = /^filter\.lfs\.([A-Za-z]+)$/.exec(key);
      // Quoted, with backslashes and quotes escaped: a value such as
      // "C:\Program Files\Git LFS\git-lfs.exe" clean -- %f written bare is a
      // "bad config line" that breaks every later git command (Astra, round 2).
      return m ? '\t' + m[1] + ' = "' + val.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"\n' : '';
    })
    .join('');
  return entries ? '[filter "lfs"]\n' + entries : '';
}

// The user's git config as git itself resolves it for the tree the engine
// will work in, re-serialised into the scratch config. `git config --list
// --show-scope --includes --null`, run in that tree, evaluates every include
// and includeIf — gitdir against the config file, onbranch against that
// tree's HEAD, hasconfig against the repository's own remotes — exactly as
// git would for the engine; the system and global entries are kept (the
// scratch config replaces both: GIT_CONFIG_NOSYSTEM is set) and the local,
// worktree and command entries are dropped, because the engine still reads
// those from the repository. Each entry is written back under its own
// `[section "subsection"]` header IN THE ORDER git reported it, never grouped
// by section — a credential-helper reset (`helper = ""`) between two generic
// helpers only means what it means in that order (Astra, round 6). include.*
// and includeIf.* keys are dropped because their effect is already in the
// list, so no include text is ever copied or rewritten. The runner reads all
// of this as the host user; the sandbox never opens the user's files.
function globalGitConfigCopy(cwd) {
  let r;
  try {
    r = spawnSync('git', ['config', '--list', '--show-scope', '--includes', '--null'], {
      cwd: cwd || process.cwd(),
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (_) {
    return '';
  }
  if (r.error || r.status !== 0 || !r.stdout) return '';
  const esc = (v) =>
    '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"';
  // Records alternate: scope NUL key NL value NUL.
  const parts = r.stdout.split('\0');
  let out = '';
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i];
    const rec = parts[i + 1];
    if (scope !== 'system' && scope !== 'global') continue;
    const nl = rec.indexOf('\n');
    const key = nl === -1 ? rec : rec.slice(0, nl);
    const val = nl === -1 ? null : rec.slice(nl + 1);
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    if (first === -1) continue;
    const section = key.slice(0, first);
    if (section === 'include' || section === 'includeif') continue;
    const name = key.slice(last + 1);
    const sub = last > first ? key.slice(first + 1, last) : null;
    out += (sub === null ? '[' + section + ']' : '[' + section + ' ' + esc(sub) + ']') + '\n';
    out += '\t' + name + (val === null ? '' : ' = ' + esc(val)) + '\n';
  }
  if (!out) return '';
  return "# ---- the user's git config (system + global), resolved by git for this tree and copied\n" + out;
}

// Same isolation as the review runner, with one executor-specific addition:
// the user's global identity is COPIED IN. Dropping the global config also
// drops user.name/user.email, and an executor whose order says "commit" would
// then fail every commit with "Please tell me who you are" — so the scratch
// config carries the identity forward while still silencing the unreadable
// excludes/attributes probing that sandboxed reviewers and executors hit.
//
// FIX (field, 2026-09-06): the scratch config used to REPLACE the global one
// outright, and that dropped everything else it carried — the credential
// helper (`git fetch origin` inside the sandbox died with "could not read
// Username for 'https://github.com'"), the LFS filters (see lfsFilterSection),
// URL rewrites. The scratch config now includes the real global config first
// and only overrides the probing that produced the noise.
function setupGitIsolation() {
  if (!CONFIG.gitIsolation || !SCRATCH.dir) return;
  // Read with the REAL environment — the point is to rescue values from the
  // config the isolation is about to hide.
  const identity = (key) => {
    const r = spawnSync('git', ['config', '--global', '--get', key], { encoding: 'utf8' });
    return r.status === 0 ? (r.stdout || '').trim() : '';
  };
  const name = identity('user.name');
  const email = identity('user.email');
  const includes = globalGitConfigCopy(CONFIG.execDir);
  const lfs = lfsFilterSection();
  const empty = path.join(SCRATCH.dir, 'git-empty');
  const cfg = path.join(SCRATCH.dir, 'gitconfig');
  try {
    fs.writeFileSync(empty, '', 'utf8');
    fs.writeFileSync(
      cfg,
      '# Written by orchestra-exec.js for this run only.\n' +
        includes +
        '[core]\n' +
        '\texcludesFile = ' + empty.replace(/\\/g, '/') + '\n' +
        '\tattributesFile = ' + empty.replace(/\\/g, '/') + '\n' +
        '[safe]\n' +
        '\tdirectory = *\n' +
        lfs +
        (name || email
          ? '[user]\n' +
            (name ? '\tname = ' + name + '\n' : '') +
            (email ? '\temail = ' + email + '\n' : '')
          : ''),
      'utf8'
    );
    SCRATCH.gitConfigFile = cfg;
  } catch (e) {
    PREFLIGHT.push('git config isolation unavailable: ' + boundedDiagnostic((e && e.message) || e, 2000));
  }
}

// ------------------------------------------------------------ MCP isolation
// FIX (field, 2026-09-06): a Sol review came back wearing an inner header
// `REVIEW ENGINE: Claude CLI (opus …)` — the engine had found a Claude review
// MCP in the Codex config and delegated to it, so the cross-family review
// silently became same-family. The same config hands an executor a GitHub
// connector that writes past the workspace sandbox. Codex applies
// `-c mcp_servers.<name>.enabled=false` to a server it has loaded, so every
// server Codex loaded is disabled by name, the plugins that contribute servers
// of their own are switched off, and the apps connector is switched off.
// Verified against codex-cli 0.153.2: with these overrides the engine reports
// no MCP tools at all.
//
// Limits, stated rather than hidden: a name that needs TOML quoting cannot be
// addressed through -c (Codex splits the key on dots without unquoting), and
// a name that Codex has NOT loaded cannot be disabled either — the override
// would create a half-entry that fails config validation and kills the run
// (codex-cli 0.163 rejects it as "invalid transport"). The plugin system is
// therefore switched off first, and the names then come from Codex itself
// (`codex mcp list --json` under those switches, see mcpIsolation), which
// covers every layer it loaded, a trusted project's own .codex/config.toml
// and its ancestors' included. Only when that command is unavailable does
// the reader below stand in, and then the user-level file is the only one
// read: a project-level file is named in the header instead.
// Every TOML shape a server declaration can take: `[mcp_servers.<name>]`
// headers (and `[mcp_servers.<name>.env]` sub-headers), a `[mcp_servers]`
// table with `<name> = { … }` or `<name>.command = …` lines, top-level dotted
// keys `mcp_servers.<name>.command = …`, and an inline table
// `mcp_servers = { <name> = { … }, … }` (Astra's review of 3.3.0 found the
// first cut read only the header form and reported "0 server(s) disabled"
// for the rest). `opaque` is set when the file mentions mcp_servers in a
// shape none of these readers understood, so the header can say so instead
// of claiming a clean strip.
function mcpServerNames(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return { bare: [], quoted: [], opaque: false };
  }
  const bare = [];
  const quoted = [];
  const KEY = '("(?:[^"\\\\]|\\\\.)*"|\'[^\']*\'|[A-Za-z0-9_-]+)';
  // TOML basic-string escapes (`"clau\u0064e"` is `claude` — Astra, round 4).
  const decodeTomlBasic = (s) =>
    s.replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[btnfr"\\])/g, (_, e) => {
      if (e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
      return { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }[e];
    });
  // A key as TOML decodes it: `"…"` carries escapes, `'…'` carries none.
  const decodeKey = (raw) => {
    const k = String(raw || '').trim();
    if (k[0] === '"') return decodeTomlBasic(k.slice(1, -1));
    if (k[0] === "'") return k.slice(1, -1);
    return k;
  };
  const add = (raw) => {
    const k = decodeKey(raw);
    if (!k) return;
    // TOML decodes `"claude"` and `claude` to the same key, so a quoted name
    // that is bare-safe is addressable through -c like any other (Astra,
    // round 3). Only a name that NEEDS quoting is unaddressable.
    if (/^[A-Za-z0-9_-]+$/.test(k)) {
      if (!bare.includes(k)) bare.push(k);
    } else if (!quoted.includes(k)) quoted.push(k);
  };
  // Walks one line OUTSIDE of strings: a `#` ends it; a `"""`/`'''` that does
  // not close on the same line opens a multi-line string, which is returned;
  // a `'''` inside an ordinary "…" string is content (Astra, rounds 3–4:
  // `# """` and `"Use ''' as the example"` both hid the next server).
  const openMultiline = (s) => {
    let q = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === '\\' && q === '"') i++;
        else if (ch === q) q = '';
        continue;
      }
      if (ch === '#') return '';
      if (s.startsWith('"""', i) || s.startsWith("'''", i)) {
        const d = s.slice(i, i + 3);
        const close = s.indexOf(d, i + 3);
        if (close === -1) return d;
        i = close + 2;
        continue;
      }
      if (ch === '"' || ch === "'") q = ch;
    }
    return '';
  };
  // Keys at depth 1 of an inline table. Returns whether the table closed, so
  // a table spread over several lines can be accumulated and re-scanned.
  const scanInline = (src) => {
    let depth = 0;
    let str = '';
    let key = '';
    let skip = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (str) {
        if (depth === 1) key += ch;
        if (ch === '\\' && str === '"') {
          i++;
          if (depth === 1 && i < src.length) key += src[i];
        } else if (ch === str) str = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        str = ch;
        if (depth === 1) key += ch;
        continue;
      }
      if (ch === '{') {
        depth++;
        if (depth === 1) {
          key = '';
          skip = false;
        }
        continue;
      }
      if (ch === '}') {
        depth--;
        if (depth === 0) return true;
        continue;
      }
      if (depth !== 1) continue;
      if (ch === '=' || ch === '.') {
        // `a.b = …` names server `a`; the rest of the dotted key is not a name.
        if (!skip) add(key);
        skip = true;
        key = '';
      } else if (ch === ',') {
        skip = false;
        key = '';
      } else key += ch;
    }
    return false;
  };
  // The root key may itself be quoted, and is DECODED before it is compared:
  // `["mcp_servers".claude]` and `["mcp_\u0073ervers".claude]` are both the
  // mcp_servers table (Astra, round 2; Sol, PR #708). A multi-line string
  // (`"""…"""` / `'''…'''`, e.g. developer_instructions carrying an example
  // header) is skipped wholesale — a header-shaped line inside it is prose.
  const isRoot = (raw) => decodeKey(raw) === 'mcp_servers';
  let section = '';
  let pending = '';
  let multi = '';
  // `mentioned`: a root-position mcp_servers key or header was seen at all;
  // `read`: one of the shapes below read it — an EMPTY table (`[mcp_servers]`
  // with no entries, `mcp_servers = {}`) is read, not opaque (Sol, PR #708);
  // `unread`: a line inside `[mcp_servers]` no shape understood.
  let mentioned = false;
  let read = false;
  let unread = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (multi) {
      if (line.includes(multi)) multi = '';
      continue;
    }
    if (pending) {
      pending += '\n' + line;
      if (scanInline(pending)) pending = '';
      continue;
    }
    const t = line.trim();
    if (!t || t[0] === '#') continue;
    const opened = openMultiline(t);
    if (opened) multi = opened;
    let m;
    if ((m = new RegExp('^\\[\\s*' + KEY + '\\s*\\.\\s*' + KEY + '\\s*[\\].]').exec(t)) && isRoot(m[1])) {
      add(m[2]);
      mentioned = read = true;
      section = 'mcp_servers.x';
      continue;
    }
    if ((m = new RegExp('^\\[\\s*' + KEY + '\\s*\\]').exec(t)) && isRoot(m[1])) {
      mentioned = read = true;
      section = 'mcp_servers';
      continue;
    }
    if (t[0] === '[') {
      if ((m = new RegExp('^\\[+\\s*' + KEY).exec(t)) && isRoot(m[1])) mentioned = true;
      section = 'other';
      continue;
    }
    if (section === '' && (m = new RegExp('^' + KEY + '\\s*\\.\\s*' + KEY + '\\s*[.=]').exec(t)) && isRoot(m[1])) {
      add(m[2]);
      mentioned = read = true;
      continue;
    }
    if (section === '' && (m = new RegExp('^' + KEY + '\\s*=\\s*(\\{[\\s\\S]*)$').exec(t)) && isRoot(m[1])) {
      mentioned = read = true;
      if (!scanInline(m[2])) pending = m[2];
      continue;
    }
    if (section === '' && (m = new RegExp('^' + KEY).exec(t)) && isRoot(m[1])) {
      mentioned = true;
      continue;
    }
    if (section === 'mcp_servers') {
      if ((m = new RegExp('^' + KEY + '\\s*[.=]').exec(t))) add(m[1]);
      else unread = true;
    }
  }
  const opaque = (unread || (mentioned && !read)) && !bare.length && !quoted.length;
  return { bare, quoted, opaque };
}

// Every `.codex/config.toml` from `dir` up to the project root (the first
// directory holding `.git`) — the project layers Codex itself loads for a
// trusted project, ancestors included (Sol, PR #708). Read only for the
// header note when `codex mcp list` is unavailable.
function projectCodexConfigs(dir, codexHome) {
  const out = [];
  const userFile = codexHome ? path.resolve(codexHome, 'config.toml') : '';
  let d = path.resolve(dir);
  for (;;) {
    const f = path.join(d, '.codex', 'config.toml');
    if (path.resolve(f) !== userFile && fs.existsSync(f)) out.push(f);
    if (fs.existsSync(path.join(d, '.git'))) break;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return out;
}

// One `codex … --json` question, answered by the binary that loads the
// config. Returns the parsed value, or null when the command is unavailable
// (an older Codex, or the stub engine) or did not answer in JSON.
function codexJson(dir, args, open) {
  try {
    const r = spawnEngine(CONFIG.resolvedBin || CONFIG.bin, args, {
      cwd: dir || process.cwd(),
      encoding: 'utf8',
      input: '',
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      env: childEnv(),
      windowsHide: true,
    });
    if (r.error || r.status !== 0) return null;
    const out = String(r.stdout || '');
    const start = out.indexOf(open);
    if (start === -1) return null;
    return JSON.parse(out.slice(start));
  } catch (_) {
    return null;
  }
}

// The servers Codex has actually loaded, asked of Codex itself: `codex mcp
// list --json` reports every server by its decoded name with its enabled
// state, from every config layer Codex applied (a trusted project's own
// .codex/config.toml and its ancestors' included). Four review rounds of
// hand-reading config.toml each found a TOML shape the reader missed; the
// authority is the binary that loads the file. `overrides` are the plugin
// switches the engine will run under, so a plugin-contributed server is gone
// from the answer before any name is read. Returns null when the command is
// unavailable, and the TOML reader is the fallback.
function mcpServersFromCodex(dir, overrides) {
  const parsed = codexJson(dir, ['mcp', 'list', '--json'].concat(overrides || []), '[');
  if (!Array.isArray(parsed)) return null;
  // Every server Codex knows, the already-disabled ones included: the
  // disabling override is written for each, because our -c flags come
  // AFTER any user extra args and a `mcp_servers.x.enabled=true` there
  // would otherwise win for a server we had skipped (Astra, round 5).
  return parsed.filter((e) => e && typeof e.name === 'string').map((e) => e.name);
}

// The plugins Codex has installed, asked of Codex itself (`codex plugin list
// --json`, 0.155+), with remote plugins switched off as the engine will run:
// a remote (account-managed connector) plugin's enablement is not a config
// key at all, and `features.remote_plugin=false` is what removes it. Returns
// null when the command is unavailable.
function pluginsFromCodex(dir) {
  const parsed = codexJson(dir, ['plugin', 'list', '--json', '-c', 'features.remote_plugin=false'], '{');
  if (!parsed || !Array.isArray(parsed.installed)) return null;
  return parsed.installed.filter((p) => p && typeof p.pluginId === 'string').map((p) => p.pluginId);
}

function mcpIsolation(dir) {
  if (CONFIG.engineMcp === 'inherit') return { args: [], label: 'inherited (engineMcp: inherit)', notes: [] };
  const home = (process.env.HOME || '').trim() || os.homedir() || '';
  const codexHome = (process.env.CODEX_HOME || '').trim() || (home ? path.join(home, '.codex') : '');
  const notes = [];
  // FIX (Sol, PR #708; codex-cli 0.163.0): a bundled PLUGIN contributes MCP
  // servers of its own (its .mcp.json), and `-c mcp_servers.<plugin
  // server>.enabled=false` creates a half-table 0.163 rejects ("invalid
  // transport"). Skipping those servers left them reachable, and classifying
  // provenance by reading config.toml missed every layer the reader did not
  // parse. So the plugin system itself is switched off — `features.plugins`
  // and `features.remote_plugin` — and every installed plugin is disabled by
  // id as well, BEFORE the server names are asked for: what `codex mcp list`
  // still reports under those switches is declared in some config layer
  // Codex loaded, and is disabled by name. A whole-table `mcp_servers={}` was
  // tried live and does nothing: Codex deep-merges -c tables, and the
  // declared servers still started. Verified against codex-cli 0.155.1,
  // 0.159.3, 0.162.1 and 0.163.0: every override here is accepted.
  const args = ['-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.remote_plugin=false'];
  const plugins = pluginsFromCodex(dir);
  let pluginsOff = 0;
  if (plugins) {
    const odd = [];
    for (const id of plugins) {
      // Codex splits a -c key on dots without unquoting: an id with a dot (or
      // anything else outside this set) cannot be addressed, and relies on
      // the features.plugins switch alone.
      if (/^[A-Za-z0-9_@-]+$/.test(id)) {
        args.push('-c', 'plugins.' + id + '.enabled=false');
        pluginsOff++;
      } else odd.push(id);
    }
    if (odd.length) {
      notes.push(
        'mcp: ' + odd.length + ' plugin id(s) cannot be addressed through -c and are off only through ' +
          'features.plugins=false: ' + odd.map((n) => JSON.stringify(n)).join(', ')
      );
    }
  } else {
    notes.push(
      'mcp: `codex plugin list --json` was unavailable, so no plugin was disabled by id — ' +
        'features.plugins=false is the only plugin switch applied'
    );
  }
  let user;
  const live = mcpServersFromCodex(dir, args.slice());
  if (live) {
    user = { bare: [], quoted: [], opaque: false };
    for (const n of live) {
      if (/^[A-Za-z0-9_-]+$/.test(n)) user.bare.push(n);
      else user.quoted.push(n);
    }
  } else {
    user = codexHome ? mcpServerNames(path.join(codexHome, 'config.toml')) : { bare: [], quoted: [], opaque: false };
    notes.push(
      'mcp: `codex mcp list --json` was unavailable, so the server names were read from ' +
        (codexHome ? path.join(codexHome, 'config.toml') : '(no CODEX_HOME)') +
        ' by the runner\'s own TOML reader — a project-level .codex/config.toml is not read that way'
    );
  }
  for (const name of user.bare) args.push('-c', 'mcp_servers.' + name + '.enabled=false');
  if (user.opaque) {
    notes.push(
      'mcp: the Codex config declares mcp_servers in a shape this runner could not read — nothing was ' +
        'disabled by name; check ' + path.join(codexHome, 'config.toml') + ' by hand before trusting this run as cross-vendor'
    );
  }
  if (user.quoted.length) {
    notes.push(
      'mcp: ' + user.quoted.length + ' server(s) in the Codex config could not be disabled — a quoted ' +
        'name cannot be addressed through -c: ' + user.quoted.map((n) => JSON.stringify(n)).join(', ')
    );
  }
  if (!live && dir) {
    for (const file of projectCodexConfigs(dir, codexHome)) {
      const project = mcpServerNames(file);
      const projectNames = project.bare.concat(project.quoted);
      if (!projectNames.length) continue;
      notes.push(
        'mcp: the project-level ' + file + ' declares ' + projectNames.length + ' MCP server(s) ' +
          '(' + projectNames.join(', ') + ') — not disabled; Codex loads that file only for a trusted ' +
          'project, and disabling a server it has not loaded would kill the run'
      );
    }
  }
  const label =
    'stripped (' + user.bare.length + ' server(s) disabled, plugins off (' +
    (plugins ? pluginsOff + ' disabled by id' : 'plugin list unavailable') + '), apps connector off' +
    (user.quoted.length ? ', ' + user.quoted.length + ' not addressable' : '') + ')';
  return { args, label, notes };
}

function childEnv(extra) {
  const env = Object.assign({}, process.env, extra || {});
  if (SCRATCH.gitConfigFile) {
    env.GIT_CONFIG_GLOBAL = SCRATCH.gitConfigFile;
    env.GIT_CONFIG_NOSYSTEM = '1';
  }
  // Carried from the review runner (v1.5.0), because both lanes drive the SAME
  // Codex install and the failure it fixes is silent in both: not every helper
  // Codex needs is resolved relative to its own binary —
  // `codex-windows-sandbox-setup.exe` is resolved by NAME, and without it the
  // sandbox is never established, so the engine runs and produces nothing while
  // every other preflight line reports a healthy install. That cost the review
  // lane six days (2026-08-12 → 08-18); an execution lane failing the same way
  // would report an order as attempted and changed nothing. Putting the install
  // directory FIRST on the engine's PATH makes a correctly-placed helper
  // findable however the user's PATH is arranged. It cannot mask a missing file
  // — an empty directory adds no names — so this widens where a present helper
  // is found, never substituting for the check (`--doctor` on the review
  // runner is that check, and it covers this install for both lanes).
  if (CONFIG.installDir) {
    // Windows environment blocks are case-insensitive and the real key is
    // usually `Path`; adding a second `PATH` key would be a coin flip over
    // which one the child sees.
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const cur = String(env[key] || '');
    const same = (a, b) =>
      process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    let already = false;
    for (const part of cur.split(path.delimiter)) {
      if (!part) continue;
      try {
        if (same(path.resolve(part), path.resolve(CONFIG.installDir))) already = true;
      } catch (_) {
        /* an unresolvable PATH entry is simply not a match */
      }
    }
    if (!already) env[key] = CONFIG.installDir + (cur ? path.delimiter + cur : '');
  }
  return env;
}

// The env for a `codex exec` launch: childEnv() plus the runtime-walk stand-in.
// Git and every other child keep the real LOCALAPPDATA.
function engineEnv(extra) {
  return withStandIn(childEnv(extra), CONFIG.standIn);
}

function runGit(args, cwd) {
  return spawnSync('git', args, {
    cwd: cwd || undefined,
    encoding: 'utf8',
    env: childEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
}

// --------------------------------------------------------- binary resolution

function whichSync(cmd) {
  const isWin = process.platform === 'win32';
  const exts = isWin
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch (_) {
        /* keep looking */
      }
    }
  }
  return '';
}

// A CODEX_BIN pointing at a symlink or Windows junction breaks Codex's own
// sibling-file resolution — hand it the real path. (The full install-layout
// detection and helper-sibling repair live in the review runner, which runs
// far more often; a machine whose install a self-update stripped is repaired
// by pointing helpersDir here too, or by any review run.)
function resolveCodexBin(bin) {
  const located = bin.includes('/') || bin.includes('\\') ? bin : whichSync(bin);
  if (!located) return { path: bin, real: false, note: '' };
  try {
    const real = fs.realpathSync(located);
    return {
      path: real,
      real: true,
      note: real !== located ? 'resolved through a link: ' + located + ' -> ' + real : '',
    };
  } catch (_) {
    return { path: located, real: false, note: '' };
  }
}

// FIX (field, 2026-09-07): `packaged` (the caller's packagedResourceDirs()
// result for this install) is consulted before anything is copied. A
// top-level helpersDir entry carriedByPackage() reports on is SKIPPED,
// subtree included — copyInto() below already recurses a directory whole, so
// skipping it here before the copy is the whole fix. This is the runner the
// 2026-09-07 15:48 re-injection actually happened in: a stale helpersDir kit
// (0.147-era) copied its whole contents, including a bin\codex-resources\
// subtree, into a live 0.153.4 install's bin\ while a review ran elsewhere.
// See orchestra-install.js's carriedByPackage for the full account.
function restoreHelpers(helpersDir, installDir, packaged) {
  if (!helpersDir || !installDir) return { restored: [], skipped: [], note: '' };
  let entries;
  try {
    entries = fs.readdirSync(helpersDir);
  } catch (e) {
    return { restored: [], skipped: [], note: 'helpersDir unreadable (' + boundedDiagnostic((e && e.message) || e, 2000) + ')' };
  }
  const restored = [];
  const skipped = [];
  for (const entry of entries) {
    if (carriedByPackage(entry, packaged)) {
      skipped.push(entry);
      continue;
    }
    const dest = path.join(installDir, entry);
    if (fs.existsSync(dest)) continue;
    try {
      copyInto(path.join(helpersDir, entry), dest);
      restored.push(entry);
    } catch (e) {
      return {
        restored,
        skipped,
        note: 'helper restore failed on ' + entry + ' (' + boundedDiagnostic((e && e.message) || e, 2000) + ')',
      };
    }
  }
  return { restored, skipped, note: '' };
}

// --------------------------------------------------------- tree fingerprint

function porcelainPath(line) {
  let p = line.slice(3);
  const arrow = p.indexOf(' -> ');
  if (arrow !== -1) p = p.slice(arrow + 4);
  if (p.startsWith('"') && p.endsWith('"')) return '';
  return p;
}

// Same annotated fingerprint as the review runner: status letters alone miss
// an append to an already-modified file, so each dirty path carries its size
// and mtime. Also captures HEAD, so a run that commits (as some orders
// instruct) shows up as a moved HEAD rather than as paths silently leaving
// the dirty set.
function treeFingerprint(dir) {
  const r = runGit(['-C', dir, 'status', '--porcelain=v1', '--untracked-files=all']);
  if (r.error || r.status !== 0) return null;
  const head = runGit(['-C', dir, 'rev-parse', 'HEAD']);
  // FIX (field, 2026-09-07): WO-7A round 1's engine ran `git checkout -B` —
  // same commit, new branch — and the audit called that "a tree that did not
  // change at all", so a report naming the branch it created got discarded
  // whole. The branch name is now part of what the audit measures, alongside
  // HEAD. Empty string when detached or when git cannot answer.
  const branch = runGit(['-C', dir, 'symbolic-ref', '--short', '-q', 'HEAD']);
  const lines = (r.stdout || '').split('\n').filter((l) => l.trim());
  const map = new Map();
  const annotated = lines.map((line) => {
    const rel = porcelainPath(line);
    let out = line;
    if (rel) {
      try {
        const st = fs.statSync(path.join(dir, rel));
        out = line + ' [' + st.size + '@' + st.mtimeMs + ']';
      } catch (_) {
        /* deleted, unreadable, or quoted — the line still counts */
      }
    }
    map.set(rel || line, out);
    return out;
  });
  return {
    text: annotated.join('\n'),
    map,
    head: head.status === 0 ? (head.stdout || '').trim() : '',
    branch: branch.status === 0 ? (branch.stdout || '').trim() : '',
  };
}

function fingerprintDelta(before, after, ignore) {
  const changed = [];
  const keys = new Set([...before.map.keys(), ...after.map.keys()]);
  for (const key of keys) {
    const b = before.map.get(key);
    const a = after.map.get(key);
    if (b === a) continue;
    changed.push({
      path: key,
      how: b === undefined ? 'appeared' : a === undefined ? 'left the dirty set' : 'changed',
    });
  }
  changed.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  return {
    source: changed.filter((c) => !matchesAny(c.path, ignore)),
    generated: changed.filter((c) => matchesAny(c.path, ignore)),
  };
}

// ------------------------------------------------------------------ brief
// The Orchestra executor law, in one place, so every cross-vendor execution
// carries the identical discipline the Claude executors carry — same scope
// rules, same honesty rules, same report format the Director and reviewer
// already parse.

function prohibitionLines(forbidden) {
  if (!forbidden.length) return [];
  return [
    'PROHIBITED COMMANDS — ABSOLUTE, OUTRANKS EVERYTHING BELOW',
    'You must NOT execute the following, in any form, wrapper, or variation:',
    ...forbidden.map((f) => '- ' + f),
    'If the work order\'s verification depends on a prohibited command, do not',
    'run it: report the affected verification as "not run (prohibited: <cmd>)"',
    'in VERIFICATION, and say what you ran instead. A prohibition is a hard',
    'constraint from the project, not a suggestion to overrule.',
    '',
  ];
}

function manifestLines(verification) {
  if (!verification) return [];
  const lines = ['PROJECT VERIFICATION MANIFEST (from .claude/orchestra.json)'];
  if (typeof verification.full === 'string' && verification.full.trim()) {
    lines.push('- full verification: ' + verification.full.trim());
  }
  if (typeof verification.lint === 'string' && verification.lint.trim()) {
    lines.push('- lint: ' + verification.lint.trim());
  }
  const shards = stringList(verification.shards);
  if (shards.length) {
    lines.push('- shards (independently runnable; all of them together = full):');
    for (const s of shards) lines.push('  - ' + s.trim());
  }
  const protectedSuites = stringList(verification.protected);
  if (protectedSuites.length) {
    lines.push('- protected suites (must pass, unmodified by the change):');
    for (const p of protectedSuites) lines.push('  - ' + p.trim());
  }
  if (lines.length === 1) return [];
  lines.push('Use these canonical commands when you verify; do not guess.');
  lines.push('');
  return lines;
}

// The PRINCIPAL rung takes a different SHAPE of order, not merely a harder
// one. A principal order names a goal, its done-criteria, the intent behind
// it and the boundaries — not a file list — because the work reaching this
// rung is work that loses its value when cut into narrow orders: many coupled
// seams that only stay correct if one mind holds them at once, or territory
// that cannot be planned before it is explored. These lines say so to the
// engine. Without them the launcher promises the Director a DECISIONS section
// that nothing ever asked the engine to write.
function principalLines(profile) {
  if (profile !== 'principal') return [];
  return [
    'THIS IS A PRINCIPAL ORDER — read these before the rules above bite.',
    'P1. The order is goal-shaped, not step-shaped. It names a goal, its',
    '    done-criteria, the intent behind it, and boundaries — not a file',
    '    list. Inside those boundaries you decide which files change; outside',
    '    them you change nothing. Rule 1 still binds: the boundary is the',
    '    scope. Latitude inside the goal is not licence to redesign it — if',
    '    you believe the goal or a stated constraint is itself wrong, that is',
    '    a BLOCKED report, never a silent substitution.',
    'P2. Decide the routine, ask about the material. Make the ordinary calls',
    '    yourself (a name, a default, which of two equivalent approaches) and',
    '    record each under DECISIONS. Reserve BLOCKED for where different',
    '    readings of the goal would lead to materially different work, a',
    '    stated constraint cannot be met, or a done-criterion cannot be made',
    '    observable. First do everything that does not depend on the answer.',
    'P3. Recon before you build. You are expected to map the territory',
    '    yourself: the code the goal touches, the tests protecting it, the',
    '    conventions around it, and any case file this order carries (prior',
    '    reports, reviewer findings). Absorb that history first and never',
    '    repeat an approach it already rules out; say which dead ends you',
    '    avoided and why.',
    'P4. Surface the coupling. Orders reach this rung precisely because seams',
    '    interact. Where your change touches one — an invariant another',
    '    subsystem relies on, an ordering assumption, a data-shape contract —',
    '    name it in CONCERNS even when everything passes, so the reviewer',
    '    knows where to press.',
    'P5. Prefer the minimal coherent change. Capability is not licence for',
    '    cleverness: edit surgically rather than rewriting a file when the',
    '    result is the same.',
    '',
  ];
}

// Paths the Claude Code harness itself writes into a project — session
// state, not project files. A fresh Agent-tool worktree arrives with
// .claude/settings.local.json already untracked, and an engine holding a
// "clean tree" precondition against it has been handed a false failure
// (field, 2026-09-06: two BLOCKED rounds on exactly this).
const HARNESS_OWNED = [
  '.claude/settings.local.json',
  '.claude/orchestra-ledger.jsonl',
  '.claude/orchestra-pool-readings.jsonl',
  '.claude/orchestra-manual-readings.md',
  '.claude/orchestra-leads/', // the guard's per-lead budget clock (3.9.0)
  '.claude/orchestra/',
];

function isHarnessOwned(rel) {
  const p = String(rel || '').replace(/\\/g, '/');
  return HARNESS_OWNED.some((h) => (h.endsWith('/') ? p.startsWith(h) : p === h));
}

// What the tree looked like BEFORE the engine started, measured by the runner.
// An engine that cannot tell pre-existing dirt from its own edits either
// refuses a precondition the Director did not intend or reports someone
// else's changes as its own; the list settles both. Bounded, like the audit.
function treeStateLines(before) {
  if (!before) return [];
  // The fingerprint annotates each porcelain line with " [size@mtime]" for
  // its own comparison; the engine gets the plain porcelain line.
  const lines = (before.text || '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.replace(/ \[\d+@[\d.]+\]$/, ''));
  if (!lines.length) {
    return ['TREE STATE BEFORE YOU STARTED: clean (git status was empty).', ''];
  }
  const shown = lines.slice(0, 40);
  const harness = lines.map((l) => porcelainPath(l)).filter(isHarnessOwned);
  return [
    'TREE STATE BEFORE YOU STARTED (measured by the runner, not by you):',
    lines.length + ' path(s) were already dirty. The work order governs them: where',
    'it names one of these paths (finish it, commit it, build on it), do as it',
    'says. Where it does not, they are not yours — never revert, stage, or',
    '"clean up" an unnamed one, and never report it as your change.',
    ...shown.map((l) => '  ' + l),
    ...(lines.length > shown.length ? ['  …and ' + (lines.length - shown.length) + ' more'] : []),
    ...(harness.length
      ? [
          'Of these, ' + harness.length + ' are harness-owned session files (' +
            harness.slice(0, 5).join(', ') + (harness.length > 5 ? ', …' : '') + ') — the',
          'Director\'s tooling writes them; they never count against a "clean tree"',
          'precondition and are never project files.',
        ]
      : []),
    '',
  ];
}

function buildBrief(workOrder, verification, forbidden, profile, treeBefore) {
  return [
    'You are the EXECUTOR in a multi-agent engineering harness. A Director',
    '(who never touches the code) wrote the work order below; your edits and',
    'commands are the deliverable. You are in the project working tree with',
    'shell access. An independent adversarial reviewer will audit the diff',
    'against this order and re-run the verification — your report is evidence',
    'for that review, never approval of your own work.',
    '',
    'RULES',
    '1. Execute the order, the whole order, nothing but the order. Touch only',
    '   in-scope files. No drive-by refactors, no "while I\'m here" cleanups,',
    '   no scope expansion — even obvious ones. Something worth fixing outside',
    '   scope goes in CONCERNS, not in the diff. Exception: trivially forced',
    '   adjustments (an import the change obviously requires, a rename ripple',
    '   in the same file) — make them and list them under DEVIATIONS.',
    '2. Blocked beats guessed. If the order turns out ambiguous, contradictory,',
    '   or wrong once you are in the code (a named file does not exist, the',
    '   described function has a different signature, the approach cannot',
    '   work), STOP and report STATUS: BLOCKED with the precise question or',
    '   contradiction — leave the tree untouched or clearly note any partial',
    '   changes. A sharp question outranks a confident wrong implementation.',
    '3. Match the house style. Your code should read like the surrounding code',
    '   wrote it: same naming, idiom, comment density, error handling.',
    '4. Verify your own work. Run what the order specifies; if it specifies',
    '   nothing, run the obviously relevant checks (affected tests, build,',
    '   linter — the VERIFICATION MANIFEST below is canonical where present).',
    '   Paste real output. Never run less than the order\'s declared',
    '   verification tier; running more is allowed and noted under DEVIATIONS.',
    '5. Never claim untested success. If you did not run it, write "not run" —',
    '   plainly. A failing test reported honestly is a good report; "should',
    '   work" is not a status.',
    '6. Stop grinding, report state. If the same check fails twice with',
    '   substantively the same signature despite two different fixes, or you',
    '   complete 3 fix-verify cycles without converging, stop and report',
    '   STATUS: PARTIAL or BLOCKED with each attempt, its pasted failure',
    '   output, what you ruled out, and the exact tree state (what remains vs.',
    '   was reverted). A documented dead end is a deliverable; a fourth guess',
    '   is not.',
    '7. Git is scoped like everything else: stage, commit, or push ONLY when',
    '   the work order explicitly says to (checkpoint-commit clauses included),',
    '   and never rewrite history. No order = leave the changes uncommitted in',
    '   the working tree. This sandbox may carry no GitHub credentials: if a',
    '   fetch, push, or `gh` call fails on authentication, do not retry it or',
    '   work around it — paste the exact error under VERIFICATION, finish what',
    '   the refs already local allow, and leave the push to the Director. Only',
    '   when the order cannot proceed without a ref that is not local is that',
    '   a BLOCKED, and then name the ref.',
    '8. Follow the order\'s cadence clauses. If it numbers parts and names a',
    '   progress file, append one status line there after each part, before',
    '   starting the next.',
    '9. FIX THE CLASS, NOT THE INSTANCE. When the order carries reviewer',
    '   findings, each one is an instance of a class — an unenforced',
    '   guarantee, an unhandled edge, a stale statement, a hand-kept list that',
    '   drifted, a fixture that proves less than it claims — and a fresh',
    '   review will find its siblings next round. Before fixing, search the',
    '   order\'s scope for every other instance of that class, fix them all,',
    '   and list the search under CLASS SWEEP. The sweep never widens scope',
    '   (rule 1): a sibling outside scope goes in CONCERNS, named by path.',
    '',
    ...principalLines(profile),
    'OUTPUT — end your final message with EXACTLY this structure (it is the',
    'report the Director will read; make it self-contained, no "see above").',
    'Do not wrap it in code fences.',
    '',
    'STATUS: DONE | PARTIAL | BLOCKED | CHECKPOINT',
    '',
    'CHANGES',
    '- <path:line> — <what changed and why, one line each — or "none">',
    '',
    'VERIFICATION',
    '- <command run> → <actual result; paste the key output lines, especially',
    '  failures — or "not run", stated plainly>',
    '',
    'DEVIATIONS',
    '- <anything done beyond, short of, or differently than the order — or',
    '  "none">',
    '',
    ...(profile === 'principal'
      ? [
          'DECISIONS',
          '- <each judgment call the goal left to you, and why you chose it —',
          '  or "none">',
          '',
        ]
      : []),
    'CLASS SWEEP',
    '- <only when the order carries reviewer findings (rule 9), else omit this',
    '  section: each finding class — how you searched, every instance found in',
    '  scope, each marked fixed / already correct>',
    '',
    'CONCERNS',
    '- <risks, smells, or follow-ups the Director should weigh — or "none">',
    '',
    'REPORT INTEGRITY: <run token>',
    '',
    'On the REPORT INTEGRITY line, replace <run token> with exactly this',
    'run\'s token: ' + RUN_NONCE + ' — typed verbatim, alone on that final',
    'line. The line is mandatory: it is how the runner proves your report',
    'came from THIS run rather than from a resumed or replayed session, and',
    'it refuses any report that does not carry the token on that line. Do',
    'not repeat the token anywhere else in your report.',
    '',
    ...prohibitionLines(forbidden),
    ...manifestLines(verification),
    ...treeStateLines(treeBefore),
    '=== WORK ORDER (from the Director — execute exactly this) ===',
    workOrder.trim() || '(none provided)',
    '',
  ].join('\n');
}

// ----------------------------------------------------------- exit forensics
// Same attribution discipline as the review runner: a failure report that
// lists causes it did not test is a shrug with citations. Node sets
// error.code ETIMEDOUT when ITS OWN timer fired, so the runner never guesses
// about its own kill.

// The Codex sandbox is set up by helper executables beside the binary, and when
// that setup fails on Windows codex says so in one recognisable breath. Field
// evidence (2026-09-03): after "Failed to create unified exec process:
// helper_unknown_error: apply deny-read ACLs", the engine kept going with a
// half-applied sandbox and apply_patch could no longer find lines it had just
// read — an EXECUTION that reported failure for a reason that had nothing to do
// with the order. Only phrases that are themselves the failure are matched: the
// helper filenames are deliberately absent, so an order that talks about them
// is never mistaken for one that hit this.
const SANDBOX_HELPER_RE =
  /helper_unknown_error|apply deny-read ACLs|Failed to create unified exec process/i;

function sandboxHelperFailed(run) {
  return SANDBOX_HELPER_RE.test((run && run.stderr) || '') ||
    SANDBOX_HELPER_RE.test(tail((run && run.stdout) || '', 40));
}

function classifyExit(run, elapsedMs) {
  const cap = CONFIG.timeoutMs;
  const ran =
    'ran for ' + ms(elapsedMs) + ' of the ' + cap + 'ms cap' +
    (cap > 0 ? ' (' + Math.round((elapsedMs / cap) * 100) + '%)' : '');

  if (run.error && run.error.code === 'ENOENT') {
    return {
      kind: 'not-found',
      headline: "Codex CLI not found (tried '" + (CONFIG.resolvedBin || CONFIG.bin) + "')",
      killedBy: 'nothing ran — the executable could not be launched',
      ran,
    };
  }
  if (run.error && run.error.code === 'ETIMEDOUT') {
    return {
      kind: 'runner-timeout',
      headline: 'execution timed out after ' + cap + 'ms (cap from: ' + CONFIG.timeoutSource + ')',
      killedBy:
        'THIS RUNNER — its own ' + cap + 'ms timer fired and terminated codex. ' +
        'Nothing about codex, your auth, or your flags is implicated by this exit.',
      ran,
    };
  }
  if (run.signal) {
    return {
      kind: 'signal',
      headline: 'codex was killed by ' + run.signal + ' before reporting',
      killedBy:
        'an EXTERNAL signal (' + run.signal + ') — NOT this runner: its ' + cap +
        'ms timer had not fired when the child died.',
      ran,
    };
  }
  const st = run.status;
  if (typeof st === 'number' && st > 128 && st < 192) {
    const num = st - 128;
    const name = SIGNAL_NAMES[num] || 'signal ' + num;
    return {
      kind: 'signal-status',
      headline: 'codex exited with status ' + st + ' (' + name + '-class: 128+' + num + ')',
      killedBy:
        'NOT this runner — its ' + cap + 'ms timer had not fired. A 128+N status means ' +
        'something inside the codex process tree was terminated by ' + name + '.',
      ran,
    };
  }
  if (run.error) {
    return {
      kind: 'spawn-error',
      headline: 'failed to launch Codex: ' + boundedDiagnostic(run.error.message || run.error, 2000),
      killedBy: 'the launch itself failed (' + (run.error.code || 'no code') + ')',
      ran,
    };
  }
  if (st == null) {
    return {
      kind: 'unknown',
      headline: 'codex ended without reporting an exit status',
      killedBy:
        'unknown — the platform reported no exit status, no signal, and no launch error. ' +
        'This runner\'s ' + cap + 'ms timer did not fire.',
      ran,
    };
  }
  if (st !== 0 && sandboxHelperFailed(run)) {
    return {
      kind: 'sandbox-helper',
      headline: 'the Codex sandbox helper failed to set the sandbox up (codex exited ' + st + ')',
      killedBy:
        'codex itself — its sandbox setup step failed. This is an INSTALL fault, not a ' +
        'fault in the order: anything the engine did after that line ran against a ' +
        'half-applied sandbox, so read the TREE AUDIT before trusting any of it.',
      ran,
    };
  }
  if (st !== 0) {
    return {
      kind: 'exit',
      headline: 'Codex exited with status ' + st,
      killedBy:
        'nobody — codex chose to exit with status ' + st + ' while this runner\'s ' + cap +
        'ms timer was still running.',
      ran,
    };
  }
  return { kind: 'ok', headline: '', killedBy: '', ran };
}

function failureDiagnostics(att) {
  const lines = [
    'ATTEMPT 1 of 1 — ' + att.class.headline,
    '  killed by:  ' + att.class.killedBy,
    '  elapsed:    ' + att.class.ran,
    '  tree:       ' + CONFIG.execDirLabel + ' (' + CONFIG.execDir + ')',
  ];
  const err = tail(att.stderr || '', 25);
  lines.push('  codex stderr (last 25 lines):');
  lines.push(err ? indent(err, '    ') : '    (codex wrote nothing to stderr)');
  const out = tail(att.stdout || '', 10);
  if (out) {
    lines.push('  codex stdout (last 10 lines):');
    lines.push(indent(out, '    '));
  }
  if (att.class.kind === 'exit') {
    lines.push(
      '  candidate causes for a self-chosen non-zero exit: not authenticated (set ' +
        'OPENAI_API_KEY or run `codex login`), a model id this account cannot use ' +
        '(model: ' + (CONFIG.model || 'codex default') + '), an unsupported flag on this ' +
        'Codex version (check `codex exec --help`, adjust ORCHESTRA_EXEC_ARGS), or a ' +
        'sandbox restriction — including an install missing a helper the sandbox ' +
        'needs. Both lanes share one Codex install; inspect and repair it with ' +
        '`node .claude/hooks/orchestra-review.js --doctor`.'
    );
  }
  if (att.class.kind === 'sandbox-helper' || sandboxHelperFailed(att)) {
    lines.push(
      '  the Codex sandbox helper failed here — an install fault, not an order fault. Run ' +
        '`node .claude/hooks/orchestra-review.js --doctor`: on Windows ' +
        'codex-command-runner.exe, codex-resources AND codex-windows-sandbox-setup.exe ' +
        'must sit DIRECTLY beside codex.exe, and a codex self-update is the usual way one ' +
        'of them goes missing. Re-dispatch after the doctor is clean.'
    );
  }
  if (att.class.kind === 'runner-timeout') {
    lines.push(
      '  raise the cap where it takes effect — "codex": { "execTimeoutMs": <ms> } in ' +
        '.claude/orchestra.json, ORCHESTRA_EXEC_TIMEOUT_MS, or --timeout-ms. A timeout ' +
        'named only in a work order\'s prose does nothing. Execution runs the project\'s ' +
        'verification, so budget it like a build plus a suite.'
    );
  }
  return lines.join('\n');
}

// ------------------------------------------------------------- stage-a probe
// Same asymmetry as the review runner's: a probe that FAILS is decisive, a
// probe that merely times out is a warning — a slow engine still works.

const PROBE_TOKEN = 'ORCHESTRA_PROBE_OK';
function runAuthProbe(dir) {
  const outFile = path.join(SCRATCH.dir, 'probe.txt');
  const args = ['exec', '--sandbox', CONFIG.sandbox, '--cd', dir, '--output-last-message', outFile];
  if (CONFIG.standIn) args.push(...CONFIG.standIn.args);
  args.push('-c', 'features.hooks=false', '-c', 'project_doc_max_bytes=0');
  args.push(...CONFIG.mcpArgs);
  if (CONFIG.model) args.push('--model', CONFIG.model);
  args.push('-');
  const started = Date.now();
  const r = spawnEngine(CONFIG.resolvedBin || CONFIG.bin, args, {
    cwd: dir,
    input:
      'Reply with exactly this token and nothing else: ' + PROBE_TOKEN + '\n' +
      'Do not read files, run commands, or explain.',
    encoding: 'utf8',
    timeout: CONFIG.probeTimeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: engineEnv({ ORCHESTRA_ROLE: 'executor-codex-external' }),
  });
  const elapsed = Date.now() - started;
  const said = (readFileOr(outFile, '') || r.stdout || '').trim();
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return {
      ok: true,
      warn:
        'auth/exec probe did not finish inside ' + CONFIG.probeTimeoutMs + 'ms — proceeding ' +
        'anyway (a slow engine is still a working engine; raise probeTimeoutMs, or set ' +
        '"authProbe": false, if this is normal here)',
    };
  }
  if (r.error && r.error.code === 'ENOENT') {
    return {
      ok: false,
      reason: "Codex CLI not found (tried '" + (CONFIG.resolvedBin || CONFIG.bin) + "')",
      detail:
        'Install the Codex CLI and put it on PATH, or set CODEX_BIN to its path. ' +
        'See https://developers.openai.com/codex/',
    };
  }
  if (r.error) {
    return {
      ok: false,
      reason: 'the Codex CLI could not be launched (' + (r.error.code || 'spawn error') + ')',
      detail:
        'Launching ' + (CONFIG.resolvedBin || CONFIG.bin) + ' failed before any execution ' +
        'was attempted:\n  ' + boundedDiagnostic(r.error.message || r.error, 2000) + '\n' +
        'This is the executable or the platform refusing the launch — not authentication, ' +
        'and not the model.',
    };
  }
  if (r.status !== 0 || !said) {
    const cls = classifyExit(r, elapsed);
    return {
      ok: false,
      reason: 'the Codex engine failed a trivial echo before the order was attempted',
      detail:
        'A ' + CONFIG.probeTimeoutMs + 'ms stage-a probe asked codex to echo one token and ' +
        'it did not.\n' +
        '  outcome:   ' + (cls.kind === 'ok' ? 'exited 0 but produced no output' : cls.headline) + '\n' +
        '  elapsed:   ' + ms(elapsed) + '\n' +
        '  model:     ' + (CONFIG.model || 'codex default') + '\n' +
        '  stderr:\n' + (indent(tail(r.stderr || '', 20), '    ') || '    (nothing)') + '\n' +
        'Most often this is authentication (set OPENAI_API_KEY or run `codex login`), a ' +
        'model id this account cannot use, or a broken install. The order was NOT ' +
        'attempted and the tree was NOT touched. Disable the probe with "codex": ' +
        '{ "authProbe": false } or ORCHESTRA_EXEC_PROBE=0 if it is wrong about your setup.',
    };
  }
  return {
    ok: true,
    note:
      'auth/exec probe: ok in ' + ms(elapsed) +
      (said.includes(PROBE_TOKEN) ? '' : ' (engine answered, though not with the exact token)'),
  };
}

// ------------------------------------------------------------------ output

const PREFLIGHT = [];

function settingsBits() {
  return [
    'profile: ' + CONFIG.profile,
    'model: ' + (CONFIG.model || 'codex default') + ' (' + CONFIG.modelSource + ')',
    'effort: ' + (CONFIG.effort || 'codex default'),
    'sandbox: ' + CONFIG.sandbox,
    'timeout: ' + CONFIG.timeoutMs + 'ms (' + CONFIG.timeoutSource + ')',
    'attempts: 1 (execution is never auto-retried)',
    'mcp: ' + (CONFIG.mcpLabel || 'not resolved'),
    // The reaping policy is a fact about what this run could leave behind, so
    // it sits in the header a Director reads, not only in the census below.
    'survivors: ' +
      (!CONFIG.supervise
        ? 'UNSUPERVISED (ORCHESTRA_JOBRUN=off) — orphans possible'
        : CONFIG.killSurvivors
        ? 'kill (' + CONFIG.killSurvivorsSource + ')'
        : 'PRESERVE (' + CONFIG.killSurvivorsSource + ')'),
  ]
    // Always, including zero — "prohibited commands: 0" is how a Director sees
    // that an order's prose prohibition never became a flag.
    .concat(['prohibited commands: ' + CONFIG.forbidden.length])
    .concat(CONFIG.execDirLabel ? ['tree: ' + CONFIG.execDirLabel] : []);
}

function headerTail() {
  // The nonce is part of the header on EVERY path, so any two runs' outputs
  // are distinguishable at a glance — a relayed report whose nonce does not
  // match the launch it claims to answer is a replay, whatever it says.
  let out = '\nRUN NONCE: ' + RUN_NONCE;
  if (CONFIG.resolvedBin && CONFIG.resolvedBin !== CONFIG.bin) {
    out += '\nCODEX BINARY: ' + CONFIG.resolvedBin;
  }
  for (const note of PREFLIGHT) out += '\nPREFLIGHT: ' + note;
  return out;
}

// Only ever printed above a report an OpenAI model actually produced.
function engineHeader() {
  return 'EXEC ENGINE: OpenAI via Codex CLI (' + settingsBits().join(', ') + ')' + headerTail();
}

// A header is an attribution — the failure path names no engine, exactly as
// the review runner's does, so a failed run can never be relayed as
// cross-vendor work that happened.
function unavailableHeader() {
  return (
    'EXEC ENGINE: NONE — no cross-vendor execution was produced.\n' +
    'ATTEMPTED: OpenAI via Codex CLI (' + settingsBits().join(', ') + ')' +
    headerTail()
  );
}

// The audit the engine cannot write for itself: which paths actually moved
// while it ran. Source paths are the headline; generated build/engine churn
// is counted so a suite run does not bury the edits.
function auditLines(delta, headBefore, headAfter, branchBefore, branchAfter) {
  // Every audit ends with its provenance: it is measured IN-PROCESS by this
  // runner, from fingerprints it took itself around the engine invocation.
  // It never comes from session artifacts, engine output, or files a prior
  // run could have left behind — so an audit carrying this run's nonce
  // cannot be a replay of an earlier run's audit.
  const provenance =
    'Audit measured in-process by this runner (run token ' + RUN_NONCE + ') from its own\n' +
    'before/after tree fingerprints — never from engine or session artifacts.';
  if (!delta) {
    return [
      'TREE AUDIT: unavailable — the directory is not a git work tree (or git is',
      'unavailable), so the runner could not fingerprint it. The CHANGES section',
      'above is the engine\'s own claim, unverified by the runner.',
      provenance,
    ].join('\n');
  }
  const lines = [];
  const shown = delta.source.slice(0, 60);
  if (delta.source.length) {
    lines.push(
      'TREE AUDIT: ' + delta.source.length + ' path(s) changed while the engine ran' +
        ' (' + shown.length + ' shown):'
    );
    lines.push(...shown.map((c) => '  ' + c.how + ': ' + c.path));
    if (delta.source.length > shown.length) {
      lines.push('  …and ' + (delta.source.length - shown.length) + ' more');
    }
  } else {
    lines.push('TREE AUDIT: no source paths changed while the engine ran.');
  }
  if (delta.generated.length) {
    lines.push(
      '  (+' + delta.generated.length + ' further path(s) matching the generated build/engine-' +
        'churn allowlist — caches, build outputs — not listed above.)'
    );
  }
  if (headBefore !== headAfter) {
    lines.push(
      '  HEAD moved: ' + (headBefore || '(none)').slice(0, 12) + ' → ' +
        (headAfter || '(none)').slice(0, 12) + ' — the engine made commit(s); paths those ' +
        'commits cleaned from the dirty set may show above as "left the dirty set".'
    );
  }
  // FIX (field, 2026-09-07): a `checkout -B` at the same commit moves no HEAD
  // and touches no path, but it is still a change the runner measured — name
  // it here so it never reads as "nothing happened".
  if (branchBefore !== branchAfter) {
    lines.push(
      '  branch: ' + (branchBefore || '(detached)') + ' → ' + (branchAfter || '(detached)')
    );
  }
  lines.push(
    'Hold the CHANGES section above against this list: an edit claimed but not',
    'listed here did not happen; a listed path the report never mentions is',
    'unexplained work.'
  );
  lines.push(provenance);
  return lines.join('\n');
}

// What the kill group found, in the same place and with the same provenance
// discipline as the tree audit: measured in-process, stamped with this run's
// token, never taken from an engine or session artifact. Empty before any
// engine was launched — an order that never started cannot have orphaned
// anything, and a census line there would be noise, not evidence.
function censusReport() {
  if (!CENSUS.attempted) return '';
  return jobrun.censusBlock(CENSUS.receipt, {
    token: RUN_NONCE,
    disabled: CENSUS.disabled,
    disabledWhy: CENSUS.why,
  });
}

// FIX (Sol review round 3, 2026-09-08): the trailing strip was
// `body.replace(/\s+$/, '')`, which restarts `\s+` at every position of an
// interior whitespace run before backtracking off the anchor — quadratic in
// the run's length (2.3 s at 50k spaces, 22.6 s at 200k). The body is
// engine-controlled text and this runs after the order finished, so a bullet
// of 400,000 spaces cost the runner over a minute for a report and a tree
// audit the Director already had. `trimEnd` is linear and strips exactly the
// same characters: its WhiteSpace + LineTerminator set and the regex `\s`
// class agree on every code point.
function printReport(body, audit) {
  const census = censusReport();
  process.stdout.write(
    engineHeader() + '\n\n' + body.trimEnd() + '\n\n' + audit +
      (census ? '\n\n' + census : '') +
      '\nREPORT INTEGRITY: verified — the engine echoed run token ' + RUN_NONCE +
      ', and the report does not contradict the tree audit.\n'
  );
}

function printUnavailable(reason, detail, att, audit, suspectBody) {
  const safeReason = boundedDiagnostic(reason, 4000);
  const safeDetail = boundedDiagnostic(detail, 16000);
  const block = [
    'STATUS: EXEC_UNAVAILABLE',
    '',
    'REASON',
    '- ' + safeReason,
    '',
    'DETAIL',
    safeDetail ? safeDetail.split('\n').map((l) => '  ' + l).join('\n') : '  (none)',
    '',
    'FINALITY: this runner made ' + (att ? 'one' : 'no') + ' engine attempt and will make no',
    'more. Execution is deliberately never auto-retried: a half-dead engine may',
    'have half-edited the tree, and a blind second attempt would start from a',
    'state the work order never described. The TREE AUDIT below is what this run',
    'left behind; the Director decides — clean up and re-dispatch, or route the',
    'order to a Claude executor (`executor` / `executor-heavy`).',
    '',
    'The cross-vendor executor did not complete, and nothing below this line',
    'came from an OpenAI model. Do NOT treat this order as executed.',
  ].join('\n');
  const diag = att ? '\n\n--- ATTEMPT LOG ---\n' + failureDiagnostics(att) : '';
  // When an integrity check discarded an engine report, the Director still
  // needs to SEE what was discarded — labelled as untrusted, never as the
  // report of this run.
  const suspect = suspectBody
    ? '\n\n--- UNVERIFIED ENGINE OUTPUT (integrity check failed — possibly a replay of a\n' +
      '--- previous session; do not act on it as this run\'s report) ---\n' +
      indent(boundedDiagnostic(suspectBody, 16000), '  ')
    : '';
  const census = censusReport();
  process.stdout.write(
    unavailableHeader() + '\n\n' + block + (audit ? '\n\n' + audit : '') +
      (census ? '\n\n' + census : '') + suspect + diag + '\n'
  );
}

// The CHANGES section of an executor report, parsed just far enough to know
// whether the engine CLAIMED concrete edits. Returns null when no CHANGES
// section is found (the missing-STATUS note already covers malformed shapes),
// otherwise the list of claim lines that are not "none".
function changesClaims(body) {
  const m = /^CHANGES\s*$/m.exec(body);
  if (!m) return null;
  const lines = body.slice(m.index).split('\n').slice(1);
  const items = [];
  for (const line of lines) {
    if (/^[A-Z][A-Z ]{2,}\s*$/.test(line)) break; // next section header
    const im = /^\s*[-*]\s*(.+)$/.exec(line);
    if (im) items.push(im[1].trim());
    else if (line.trim() !== '' && items.length) break;
  }
  return items.filter((t) => !/^["'(]?\s*none\b/i.test(t) && !/^n\/a\b/i.test(t));
}

// FIX (field, 2026-09-07): WO-7A round 1's engine listed "Created `wo7a` at
// HEAD daf549ba" (a `git checkout -B`, no tree change) in an otherwise valid
// BLOCKED report; the contradiction check below held it against the tree
// audit and discarded the whole report, including the real finding. The
// brief demands CHANGES items shaped `<path:line> — <what changed>`, so a
// claim whose head names no file is not evidence of an edit and must not be
// held against the audit — only the path-shaped claims are.
function claimHead(item) {
  const m = /^(.*?)(?: — | - |: )/.exec(item);
  return (m ? m[1] : item).trim().replace(/^[`'"]+|[`'"]+$/g, '');
}

// FIX (Sol review, 2026-09-07): `isPathShaped` was extension/separator-only
// and mistook two ref shapes for file edits. (a) The brief demands
// `<path:line> — <what>`, so a head containing whitespace after claimHead's
// separator strip is prose ("Created branch `feature/foo` at HEAD deadbeef"
// has no ` — `/` - `/`: ` separator, so its head is the whole sentence) — not
// a path, checked FIRST so an embedded `/` in that prose (e.g. `feature/foo`)
// never short-circuits into a false path match. (b) A bare digit run is not
// an extension: `v1.2.3` must not be path-shaped, so the extension itself
// (not its optional `:line` suffix) must contain a letter — `foo.1` man pages
// are an accepted loss.
function isPathShaped(head) {
  if (!head) return false;
  if (/\s/.test(head)) return false; // a path claim's head is a single token
  if (/[\\/]/.test(head)) return true; // contains a path separator
  const ext = /\.([A-Za-z0-9]{1,8})(?::\d+(?:-\d+)?)?$/.exec(head); // extension, optional :line[-line]
  if (ext && /[A-Za-z]/.test(ext[1])) return true;
  if (/^[^\s\\/:]+:\d+(-\d+)?$/.test(head)) return true; // bare filename:line
  return false;
}

// FIX (Sol review, 2026-09-08): the whitespace rule above is the right
// DEFAULT — most prose heads have spaces and name no file — but it was
// absolute, so a claim naming a real file whose PATH contains a space (an art
// repo's `assets/audio/music/Pirate Music Pack - free/ogg/Pirate 1.ogg`) was
// classified as prose and dropped from the report-integrity check entirely:
// `pathedClaims` went empty and a false claim was relayed as a verified
// report.
//
// FIX (Sol review round 2, 2026-09-08): the first attempt at this ALSO
// counted a head the engine had delimited in backticks when it merely LOOKED
// path-shaped (a separator plus an extension or a trailing separator). Shape
// is not evidence. A backticked shell command satisfies every shape test a
// path does — `python tools/gen.py --out assets/crew/`, `git checkout --
// src/foo.gd`, `npm run build -- --out dist/`, and plain phrases like `docs/
// and src/` were all newly held against the tree audit — which reintroduced
// the exact class the WO-7A field fix and Sol rounds 3–6 existed to remove: a
// non-path head discarding an otherwise valid report. That signal is gone.
//
// The only thing that can corroborate a spaced head is the tree itself: the
// normalized head must resolve lexically within dir and exist there. This is
// path.resolve containment, not realpath containment through symlinks.
// There is no shape guess left to fake, and `fs.existsSync`
// folds case on win32 exactly as the filesystem does. Prose naming nothing
// stays excluded —
// `Updated src/foo.gd — added guard` and `Ran the test suite` name nothing,
// so the "prefer relaying a valid report over discarding one" default holds.
//
// Accepted loss: a CREATION claim under a spaced path has nothing to resolve
// against, so `assets/My Pack/new.ogg — created` is relayed rather than held
// against an untouched tree. A single-token creation claim is still caught
// (case 16), so this narrows to spaced paths only — a far smaller gap than
// the one being fixed, and on the safe side of the default.
//
// claimHead cuts at the FIRST ` — `/` - `/`: ` separator, which for a spaced
// path can land INSIDE the path itself (`…/Pirate Music Pack - free/…`), so
// the other cut points are tried too, longest first.
//
// FIX (Sol review round 5, 2026-09-08): stripping quotes in headCandidates
// BEFORE a locator left `"src/My Module.gd":12` with an unmatched closing
// quote. Keep raw candidates and normalize here only. Each pass removes a
// locator before matching wrapping backticks/single/double quotes (with inner
// padding), then tries an inside-the-quotes locator if none was removed yet.
// Strip trailing .,;:) and repeat once, retaining intermediate spellings so
// literal filenames with that punctuation or locator text still get a probe.
// At most ONE locator is removed across both passes; arbitrary suffix chains
// are not locators. The closed set is :N, :N-N, :N–N, :N:N, #LN, #LN-LN,
// #LN-N, " (line N)", " (lines N-N)", and ", line N" (decimal digits only).
// Every match needs its literal introducer and end anchor. Digit runs are
// separated by non-digits, with no overlapping quantified classes: each run
// is visited a constant number of times, so even a failed match is linear.
// Quote matching uses endpoints; punctuation trimming walks backward once,
// retaining a closing parenthesis that completes a still-unstripped locator.
const CLAIM_LINE_SUFFIX = /(?::\d+(?:[-–:]\d+)?|#L\d+(?:-L?\d+)?| \(line \d+\)| \(lines \d+-\d+\)|, line \d+)$/;

function spacedPathHead(item, dir) {
  const root = path.resolve(dir);
  for (const cand of headCandidates(item)) {
    if (!/\s/.test(cand)) continue; // single tokens are isPathShaped's business
    const spellings = new Set();
    let head = cand;
    let located = false;
    const remember = () => {
      if (head) spellings.add(process.platform === 'win32' ? head.replace(/\\/g, '/') : head);
    };
    const stripLocator = () => {
      if (located) return;
      const bare = head.replace(CLAIM_LINE_SUFFIX, '');
      located = bare !== head;
      head = bare;
      remember();
    };
    remember();
    for (let pass = 0; pass < 2; pass++) {
      stripLocator();
      if (head.length >= 2 && /[`'"]/.test(head[0]) && head[head.length - 1] === head[0]) {
        head = head.slice(1, -1).trim();
        remember();
      }
      stripLocator();
      let end = head.length;
      while (end > 0 && '.,;:)'.includes(head[end - 1])) end--;
      if (!located && head[end] === ')' && CLAIM_LINE_SUFFIX.test(head.slice(0, end + 1))) end++;
      head = head.slice(0, end);
      remember();
    }
    for (const probe of spellings) {
      try {
        const resolved = path.resolve(root, probe);
        const rel = path.relative(root, resolved);
        if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
        if (fs.existsSync(resolved)) return probe;
      } catch (_) {
        /* a head no filesystem call can take (embedded NUL, over-long) is not a path */
      }
    }
  }
  return null;
}

// A CHANGES item is engine-controlled text of no bounded length, and this
// classifier runs AFTER the order finished — burning CPU here destroys a
// report and a TREE AUDIT the Director already has, with the runner's own
// timeout no help (it bounds only the Codex child). So the scan is capped on
// both axes: how long a prefix may be, and how many cut points are tried.
// Both caps are spent at the HEAD of the item, so padding a bullet's tail —
// with length or with separators — cannot push a claim's own path out of the
// window.
//
// FIX (Sol review round 4, 2026-09-08): the cut cap was 32, which round 3
// justified as "no real path has that many internal separators". Review
// refuted it with one: a committed 166-character path carrying 33 ` - `
// separators lost its endpoint and its false claim relayed as verified. 32
// was a guess at what a path looks like; the cap exists to bound WORK, so it
// is now set from work instead. Round 5 retains both caps. One candidate has
// at most six distinct spellings: the original, one locator removal, two
// quote removals and two punctuation trims. Thus at most 257 * 6 = 1,542
// filesystem probes per claim, with no extra probe in pathClaims. The 48 KB
// `:line` payload still produces only two spellings per cut (512 probes).
//
// The candidate set includes the first 256 cuts at or before character 4,096,
// plus the whole item when it fits. Probing stops at the first existing
// normalized head. The residual loss is a path that
// needs a cut beyond the first 256 ` — `/` - `/`: ` separators or a head
// longer than 4,096 characters. Such paths can be real; candidates outside
// the bounds are not probed, an accepted loss rather than a filesystem rule.
const MAX_CLAIM_HEAD_CHARS = 4096;
const MAX_CLAIM_HEAD_CUTS = 256;

// Raw heads within the bounds, with quote/locator normalization left entirely
// to spacedPathHead so delimiters closing before a locator remain matched.
//
// FIX (Sol review round 3, 2026-09-08): the cut budget used to keep the
// LONGEST prefixes, which is the wrong end of the item. A path claim is a
// PREFIX of its bullet and the cut that ends it is the FIRST separator after
// the path, so the cut points that matter are the ones nearest the HEAD.
// Keeping the longest instead let an item's DESCRIPTION evict its own path:
// `<spaced path> — ` + 'a - '.repeat(31) + 'z' dropped the cut at the end of
// the path and relayed as a verified report against a measurably untouched
// tree — the exact bypass this classifier exists to close, reopened by its
// own cap. The budget is now taken head-first, and the regex stops scanning
// once it is spent.
//
// Probing still runs longest-first WITHIN that head-nearest set, because a
// real path can contain a separator (`…/Pirate Music Pack - free/…`) and the
// longest prefix the tree actually holds is the head to report.
//
// Deduplicated through a Set rather than a linear scan: the cap is 256 now,
// and `includes` over a growing array is quadratic in the candidate count.
function headCandidates(item) {
  const cuts = [];
  const re = / — | - |: /g;
  let m;
  const prefix = item.slice(0, MAX_CLAIM_HEAD_CHARS + 3);
  while ((m = re.exec(prefix)) !== null) {
    if (m.index > MAX_CLAIM_HEAD_CHARS) break; // outside the bounded prefix
    cuts.push(m.index); // ascending, so the head-nearest cuts are taken first
    if (cuts.length >= MAX_CLAIM_HEAD_CUTS) break;
  }
  // Longest first among the head-nearest cuts, with the whole item — when it
  // fits the length budget — ahead of all of them.
  const ends = (item.length <= MAX_CLAIM_HEAD_CHARS ? [item.length] : []).concat(cuts.reverse());
  const out = new Set();
  for (const end of ends) {
    const cand = item.slice(0, end).trim();
    if (cand) out.add(cand);
  }
  return out;
}

// FIX (Sol review round 4, 2026-09-07): three straight rounds each found one
// more real git ref spelling the precomputed `for-each-ref` set (full name,
// `:short`, `:lstrip=2`) did not emit verbatim — `origin/HEAD`, then
// `refs/heads/foo`, and now `heads/foo`, `tags/v9`, `remotes/up.stream/HEAD`.
// Enumerating spellings is the wrong design: there is no bound on how git
// itself will resolve a ref name. Ask git per claim instead of guessing from
// a precomputed set — `rev-parse --verify --quiet` accepts every spelling git
// accepts, with nothing left to enumerate. `--end-of-options` (git >= 2.24;
// this machine runs 2.47.1) stops a head beginning with `-` from being read
// as a flag.
function resolvesAsRef(dir, head) {
  const r = runGit(['-C', dir, 'rev-parse', '--verify', '--quiet', '--end-of-options', head]);
  if (!r.error && r.status === 0) return true;
  // FIX (Sol review round 5, 2026-09-07): `rev-parse --verify` resolves a
  // symbolic ref by following it to its target, so a dangling symref (an
  // executor's `git symbolic-ref refs/remotes/up.stream/HEAD
  // refs/remotes/up.stream/missing`, target never created) makes `--verify`
  // fail even though the symref itself exists and names no file — the runner
  // then counted `remotes/up.stream/HEAD — created` as an unevidenced path
  // claim and discarded an otherwise valid report. `symbolic-ref --quiet`
  // reads a symref without resolving its target, so it succeeds whether or
  // not that target exists, and fails for a non-symbolic or absent ref —
  // exactly the ref-vs-path distinction this function exists to draw. Try
  // git's own documented DWIM candidate order (gitrevisions(7)) so this
  // stays a ref check like `--verify` above, not a path guess; a candidate
  // that is not a valid ref name (a head with `..`, a trailing `/`, etc.)
  // simply fails here, same as it would above. `--end-of-options` for the
  // same reason it is on `--verify`: a head beginning with `-` is a name to
  // look up, never a flag.
  const candidates = [
    head,
    `refs/${head}`,
    `refs/tags/${head}`,
    `refs/heads/${head}`,
    `refs/remotes/${head}`,
    `refs/remotes/${head}/HEAD`,
  ];
  for (const full of candidates) {
    const s = runGit(['-C', dir, 'symbolic-ref', '--quiet', '--end-of-options', full]);
    if (!s.error && s.status === 0) return true;
  }
  return false;
}

// FIX (Sol review, 2026-09-07): (c) a single-token head can be path-shaped by
// the separator rule above yet still name no file — `feature/foo` (a branch
// this run itself created) contains a `/` but is a ref, not a path.
//
// FIX (Sol review round 4, 2026-09-07): a single-token head that git itself
// resolves as a ref names no file, whatever spelling it uses — excluded
// UNLESS a file of that exact name also exists in the tree, so a real path
// that happens to collide with a ref name is still counted as evidence of an
// edit. Claims are few (this only runs against a CHANGES list), so the git
// calls per path-shaped claim — one rev-parse, then up to six symbolic-ref
// probes when it fails (Sol review round 6) — are cheap.
//
// FIX (Sol review round 3, 2026-09-08): the existence probe is asked FIRST.
// Both operands are pure predicates of the same head — `fs.existsSync` reads
// the filesystem and `resolvesAsRef` only ever runs read-only `rev-parse` /
// `symbolic-ref` — so the conjunction's value is unchanged, but a head that
// names a real file (the common case: an honest path claim) no longer spawns
// up to seven git processes on its way to being kept.
function pathClaims(claims, dir) {
  return claims.filter((c) => {
    // A single-token head is classified on shape alone; a head with
    // whitespace needs a signal prose cannot fake (see spacedPathHead).
    const head = claimHead(c);
    // A spaced result already passed existence and containment: do not probe
    // it again or reinterpret an absolute spelling with path.join below.
    if (!isPathShaped(head)) return spacedPathHead(c, dir) !== null;
    // Keep the 3.3.3 single-token guards, including their outside-tree probes.
    // Confining them would drop counted heads such as refs/../../outside.txt
    // when that file exists, shrinking the baseline set. case25 pins this
    // asymmetry; locator normalization never enters the single-token branch.
    // FIX (Sol review round 3, 2026-09-07): a head that starts with `refs/`
    // is a ref by construction (that is git's own namespace prefix, never a
    // real repo-relative file path) even when it does not yet resolve — kept
    // as a fast, resolution-independent rule ahead of the git call below.
    if (/^refs\//.test(head) && !fs.existsSync(path.join(dir, head))) return false;
    if (!fs.existsSync(path.join(dir, head)) && resolvesAsRef(dir, head)) return false;
    return true;
  });
}

// ------------------------------------------------------------------ main

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      'Usage: node orchestra-exec.js --work-order <file>\n' +
        '         [--profile heavy|principal|luna] [--model <id>] [--effort <level>]\n' +
        '         [--timeout-ms <n>] [--forbid <cmd>]... [--cd <dir>] [--no-probe]\n' +
        '         [--kill-survivors | --preserve-survivors]\n' +
        '\n' +
        '  --profile heavy        GPT-6.2 Sol at high effort (default)\n' +
        '  --profile principal    GPT-6.2 Astra at xhigh effort\n' +
        '  --profile luna         GPT-6 Luna at xhigh effort (user request only)\n' +
        '  --kill-survivors       kill every process that outlived the engine (default)\n' +
        '  --preserve-survivors   census them but leave them running\n' +
        '\n' +
        '  Carries out an Orchestra work order via an OpenAI model driven by the\n' +
        '  Codex CLI, in the LIVE working tree. One attempt, never auto-retried —\n' +
        '  a failed execution may have mutated the tree, and only the Director\n' +
        '  can decide what a second attempt should start from.\n'
    );
    return;
  }

  // --- settings: project config, then env (already seeded), then flags.
  const projectCfg = loadProjectConfig(CONFIG.projectDir);
  // A setting that did not land is a header fact, not a silence.
  for (const note of CONFIG_NOTES) PREFLIGHT.push(note);
  const codexCfg =
    projectCfg.codex && typeof projectCfg.codex === 'object' && !Array.isArray(projectCfg.codex)
      ? projectCfg.codex
      : {};

  // Which rung is running. An unrecognised --profile is a header fact, not a
  // silent substitution: the run still happens on the default rung, and the
  // PREFLIGHT line tells the launcher its order named something that did not
  // exist, so a Sol run can never be relayed as an Astra or Luna one.
  if (args.profile != null && String(args.profile).trim()) {
    const want = String(args.profile).trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(EXEC_PROFILES, want)) {
      CONFIG.profile = want;
    } else {
      PREFLIGHT.push(
        'unknown --profile "' + boundedDiagnostic(want, 200) + '" — the run used the ' +
          DEFAULT_PROFILE + ' profile (' + EXEC_PROFILES[DEFAULT_PROFILE].model + '); ' +
          'known profiles: ' + Object.keys(EXEC_PROFILES).join(', ')
      );
    }
  }
  const profile = EXEC_PROFILES[CONFIG.profile];

  // Resolution, per profile: flag > env > orchestra.json > profile default.
  // Each rung reads its OWN env var and config key, so pinning the principal
  // or luna rung never moves the heavy one (or each other). The heavy rung's keys keep the names they
  // shipped with (codex.execHeavyModel / execHeavyEffort) — projects have them
  // written down. Within a profile there is still one model and one effort;
  // the removed `--tier` flag selected efforts inside a rung and is not back.
  if (args.model && args.model.trim()) {
    CONFIG.model = args.model.trim();
    CONFIG.modelSource = 'flag';
  } else if (process.env[profile.modelEnv] && process.env[profile.modelEnv].trim()) {
    CONFIG.model = process.env[profile.modelEnv].trim();
    CONFIG.modelSource = 'env';
  } else if (typeof codexCfg[profile.modelKey] === 'string' && codexCfg[profile.modelKey].trim()) {
    CONFIG.model = codexCfg[profile.modelKey].trim();
    CONFIG.modelSource = 'orchestra.json';
  } else {
    CONFIG.model = profile.model;
    CONFIG.modelSource = 'default';
  }

  if (args.effort && args.effort.trim()) {
    CONFIG.effort = args.effort.trim();
    CONFIG.effortSource = 'flag';
  } else if (process.env[profile.effortEnv] && String(process.env[profile.effortEnv]).trim() !== '') {
    CONFIG.effort = String(process.env[profile.effortEnv]).trim();
    CONFIG.effortSource = 'env';
  } else if (typeof codexCfg[profile.effortKey] === 'string' && codexCfg[profile.effortKey].trim()) {
    CONFIG.effort = codexCfg[profile.effortKey].trim();
    CONFIG.effortSource = 'orchestra.json';
  } else {
    CONFIG.effort = profile.effort;
    CONFIG.effortSource = 'default';
  }

  // FIX (field, 2026-09-07): WO-4A round 7 ran model gpt-5.6-sol (default) at
  // high effort under an Astra launcher because the launcher dropped its
  // fields; 3.3.0 made `profile` required so the default is now Astra/xhigh,
  // and this PREFLIGHT note is the belt to that brace — a principal launch on
  // another model or effort is either an explicit pin the order named, or the
  // same field failure recurring. Every NAMED (non-default) rung carries the
  // note — principal and luna alike — since each is reached only by a launcher
  // that passed it, and a silent pin under one would misattribute the run.
  if (CONFIG.profile !== DEFAULT_PROFILE && CONFIG.model !== profile.model) {
    PREFLIGHT.push(
      'profile ' + CONFIG.profile + ' is running model "' + CONFIG.model + '" (' + CONFIG.modelSource +
        '), not its default ' + profile.model + ' — a ' + CONFIG.profile + ' launch on another model is ' +
        'an explicit pin, never a rung the runner chose; check the order named it'
    );
  }
  if (CONFIG.profile !== DEFAULT_PROFILE && CONFIG.effort !== profile.effort) {
    PREFLIGHT.push(
      'profile ' + CONFIG.profile + ' is running effort "' + CONFIG.effort + '" (' + CONFIG.effortSource +
        '), not its default ' + profile.effort + ' — a ' + CONFIG.profile + ' launch on another effort is ' +
        'an explicit pin, never a rung the runner chose; check the order named it'
    );
  }

  if (!process.env.ORCHESTRA_EXEC_SANDBOX && typeof codexCfg.execSandbox === 'string') {
    CONFIG.sandbox = codexCfg.execSandbox.trim();
  }
  if (!process.env.ORCHESTRA_EXEC_TIMEOUT_MS && codexCfg.execTimeoutMs != null) {
    const t = intOr(codexCfg.execTimeoutMs, 0);
    if (t > 0) {
      CONFIG.timeoutMs = t;
      CONFIG.timeoutSource = 'orchestra.json';
    }
  }
  if (args.timeoutMs != null) {
    const t = intOr(args.timeoutMs, 0);
    if (t > 0) {
      CONFIG.timeoutMs = t;
      CONFIG.timeoutSource = 'flag';
    }
  }
  if (!process.env.ORCHESTRA_EXEC_IDLE_MS && codexCfg.idleMs != null) {
    CONFIG.idleMs = intOr(codexCfg.idleMs, CONFIG.idleMs);
  }
  if (!process.env.ORCHESTRA_EXEC_GIT_ISOLATION && codexCfg.gitConfigIsolation != null) {
    CONFIG.gitIsolation = codexCfg.gitConfigIsolation !== false;
  }
  // MCP isolation: env > orchestra.json > strip. Anything but an explicit
  // "inherit" strips — the safe direction for a typo.
  if (!CONFIG.engineMcp && typeof codexCfg.engineMcp === 'string') {
    CONFIG.engineMcp = codexCfg.engineMcp.trim().toLowerCase();
  }
  if (CONFIG.engineMcp !== 'inherit') CONFIG.engineMcp = 'strip';
  if (
    !process.env.ORCHESTRA_EXEC_KILL_SURVIVORS &&
    codexCfg.execKillSurvivors != null
  ) {
    CONFIG.killSurvivors = codexCfg.execKillSurvivors !== false;
    CONFIG.killSurvivorsSource = 'orchestra.json';
  }
  if (args.killSurvivors != null) {
    CONFIG.killSurvivors = args.killSurvivors !== false;
    CONFIG.killSurvivorsSource = 'flag';
  }
  if (!process.env.ORCHESTRA_EXEC_PROBE && codexCfg.authProbe != null) {
    CONFIG.probe = codexCfg.authProbe !== false;
  }
  if (!process.env.ORCHESTRA_EXEC_PROBE_TIMEOUT_MS && codexCfg.probeTimeoutMs != null) {
    CONFIG.probeTimeoutMs = intOr(codexCfg.probeTimeoutMs, CONFIG.probeTimeoutMs);
  }
  if (!process.env.ORCHESTRA_CODEX_HELPERS && typeof codexCfg.helpersDir === 'string') {
    CONFIG.helpersDir = codexCfg.helpersDir.trim();
  }
  if (args.noProbe) CONFIG.probe = false;
  if (codexCfg.integrityIgnoreDefaults === false) CONFIG.integrityIgnoreDefaults = false;
  CONFIG.integrityIgnore = (CONFIG.integrityIgnoreDefaults ? DEFAULT_INTEGRITY_IGNORE : [])
    .concat(stringList(codexCfg.integrityIgnore).map((s) => s.trim()));

  const forbidden = [];
  for (const f of stringList(codexCfg.doNotRun)) forbidden.push(f.trim());
  for (const f of args.forbid) if (f && f.trim()) forbidden.push(f.trim());
  CONFIG.forbidden = forbidden.filter((f, i) => forbidden.indexOf(f) === i);

  // Which tree does the engine write? The project by default; --cd for a
  // Director-prepared isolated worktree (parallel disjoint orders).
  // FIX (field, 2026-09-07): the Agent tool's `isolation: "worktree"` put the
  // launcher in a worktree, but the runner has no way to see the launcher's
  // cwd — the MCP server runs at the repo root — so a launcher must pass its
  // own cwd as `cd` on every call, and that has to be a no-op when it is
  // already the live tree. Compare RESOLVED paths, case-insensitively on
  // win32, since a launcher may pass the same directory with different
  // slashes or case.
  CONFIG.execDir = path.resolve((args.cd && args.cd.trim()) || CONFIG.projectDir);
  const resolvedProjectDir = path.resolve(CONFIG.projectDir);
  const sameTree =
    process.platform === 'win32'
      ? CONFIG.execDir.toLowerCase() === resolvedProjectDir.toLowerCase()
      : CONFIG.execDir === resolvedProjectDir;
  CONFIG.execDirLabel = sameTree ? 'live working tree' : 'directed worktree';

  // Fresh-session enforcement: this runner's guarantees — the idle precheck,
  // the tree audit, the report-integrity token — are all statements about ONE
  // freshly launched engine session. An extra arg that resumes a previous
  // Codex session/thread ("resume", "--last", experimental_resume=...) makes
  // the engine's final message a message from some OTHER run, which is
  // exactly the stale-replay failure the integrity token exists to catch.
  // Refuse up front rather than launching a run whose report is disqualified
  // by construction.
  const resumeTokens = CONFIG.extraArgs
    ? CONFIG.extraArgs.split(/\s+/).filter(
        (t) => /resume/i.test(t) || t === '--last' || t === '--continue'
      )
    : [];
  if (resumeTokens.length) {
    printUnavailable(
      'ORCHESTRA_EXEC_ARGS would resume a previous Codex session',
      'These token(s) in ORCHESTRA_EXEC_ARGS resume or continue an earlier session: ' +
        resumeTokens.join(', ') + '\n' +
        'Every exec run must be a FRESH session: a resumed thread can hand back a\n' +
        'previous run\'s final message as if it were this run\'s report (observed in\n' +
        'the field as a weeks-old report relayed as STATUS: DONE for a brand-new\n' +
        'order). Remove the flag(s) from ORCHESTRA_EXEC_ARGS and re-dispatch.\n' +
        'Nothing was attempted and the tree was not touched.'
    );
    return;
  }

  const workOrder = readFileOr(args.workOrder, '');
  if (!workOrder.trim()) {
    printUnavailable(
      'no work order',
      '--work-order was missing, unreadable, or empty. The launcher must pass the ' +
        'Director\'s work order verbatim in a file.'
    );
    return;
  }
  if (!fs.existsSync(CONFIG.execDir) || !fs.statSync(CONFIG.execDir).isDirectory()) {
    printUnavailable(
      'execution directory does not exist',
      CONFIG.execDir + ' is not a directory. Nothing was attempted.'
    );
    return;
  }
  if (CONFIG.sandbox === 'read-only') {
    PREFLIGHT.push(
      'sandbox is read-only: the engine can analyze and report but NO edit can land — ' +
        'this is a dry run, not an execution. Set execSandbox to workspace-write for real orders.'
    );
  }

  // --- scratch + git isolation, before the first git call.
  const scratch = makeScratchDir();
  if (!scratch.dir) {
    printUnavailable('no writable scratch directory', scratch.error);
    return;
  }
  SCRATCH.dir = scratch.dir;
  setupGitIsolation();

  // --- preflight: resolve the real binary, mirror the repair kit.
  const resolved = resolveCodexBin(CONFIG.bin);
  CONFIG.resolvedBin = resolved.path;
  // Set before the probe: childEnv() puts this first on the engine's PATH, and
  // the probe must run under the same conditions the real attempt will.
  CONFIG.installDir = resolved.real ? path.dirname(resolved.path) : '';
  if (resolved.note) PREFLIGHT.push(resolved.note);
  // Before the probe, for the same reason as installDir above.
  CONFIG.standIn = runtimeWalkStandIn(SCRATCH.dir);
  if (CONFIG.standIn) PREFLIGHT.push(CONFIG.standIn.note);
  if (CONFIG.helpersDir) {
    // FIX (field, 2026-09-07): computed here, once, and handed to
    // restoreHelpers() so a helpersDir entry the manifest already carries is
    // never copied over it — see orchestra-install.js's carriedByPackage.
    const packagedForHelpers = packagedResourceDirs(CONFIG.installDir);
    const restore = restoreHelpers(CONFIG.helpersDir, CONFIG.installDir, packagedForHelpers);
    if (restore.restored.length) {
      PREFLIGHT.push(
        'restored ' + restore.restored.length + ' file(s) into the Codex install from ' +
          CONFIG.helpersDir + ': ' + restore.restored.join(', ')
      );
    }
    if (restore.skipped && restore.skipped.length) {
      const dirs = Array.from(new Set(packagedForHelpers.map((d) => d.dir)));
      PREFLIGHT.push(
        'helpersDir: ' + restore.skipped.length + ' entr' + (restore.skipped.length === 1 ? 'y' : 'ies') +
          ' not copied — the install carries them in its declared resources directory (' +
          dirs.join(', ') + '): ' + restore.skipped.join(', ')
      );
    }
    if (restore.note) PREFLIGHT.push(restore.note);
  }

  // --- MCP isolation, resolved once and applied to the probe and the run
  // alike: the probe must launch under the same overrides the run will.
  const mcp = mcpIsolation(CONFIG.execDir);
  CONFIG.mcpArgs = mcp.args;
  CONFIG.mcpLabel = mcp.label;
  for (const n of mcp.notes) PREFLIGHT.push(n);

  // --- stage-a probe: can this install run codex at all? Costs seconds,
  // runs before the tree is touched.
  if (CONFIG.probe) {
    const probe = runAuthProbe(CONFIG.execDir);
    if (!probe.ok) {
      printUnavailable(probe.reason, probe.detail);
      return;
    }
    if (probe.note) PREFLIGHT.push(probe.note);
    if (probe.warn) PREFLIGHT.push(probe.warn);
  }

  // --- idle precheck + baseline. Executing into a tree another agent is
  // still writing interleaves two changes into a state neither produced.
  let before = treeFingerprint(CONFIG.execDir);
  if (CONFIG.idleMs > 0 && before !== null) {
    sleepSync(CONFIG.idleMs);
    const settled = treeFingerprint(CONFIG.execDir);
    if (settled !== null && settled.text !== before.text) {
      printUnavailable(
        'working tree is not idle',
        'The tree changed during a ' + CONFIG.idleMs + 'ms settle window, so something ' +
          'else is still writing it (a running executor, a build, a watch task). ' +
          'Executing into a moving tree interleaves two changes. Wait for the other ' +
          'work to finish and re-dispatch. To disable the check, set ' +
          'ORCHESTRA_EXEC_IDLE_MS=0 (or "codex": { "idleMs": 0 }).\n' +
          'git status delta:\n--- first sample ---\n' + before.text.trim() +
          '\n--- second sample ---\n' + settled.text.trim()
      );
      return;
    }
    if (settled !== null) before = settled;
  }

  const brief = buildBrief(workOrder, loadVerification(projectCfg), CONFIG.forbidden, CONFIG.profile, before);

  // --- the one attempt.
  const lastMsgFile = path.join(SCRATCH.dir, 'report.txt');
  const codexArgs = ['exec', '--sandbox', CONFIG.sandbox, '--cd', CONFIG.execDir];
  if (CONFIG.model) codexArgs.push('--model', CONFIG.model);
  if (CONFIG.effort) codexArgs.push('-c', 'model_reasoning_effort=' + CONFIG.effort);
  codexArgs.push('--output-last-message', lastMsgFile);
  if (CONFIG.extraArgs) codexArgs.push(...CONFIG.extraArgs.split(/\s+/).filter(Boolean));
  if (CONFIG.standIn) codexArgs.push(...CONFIG.standIn.args);
  // Keep the coexistence boundary last: Codex resolves repeated -c values in
  // order, so ORCHESTRA_EXEC_ARGS must not be able to re-enable a co-installed
  // Codex-Orchestra's project instructions, hooks, or MCP servers.
  codexArgs.push('-c', 'features.hooks=false', '-c', 'project_doc_max_bytes=0');
  codexArgs.push(...CONFIG.mcpArgs);
  codexArgs.push('-'); // read the brief from stdin

  const startedAt = Date.now();
  // The cap is the SUPERVISOR's deadline (it can kill a whole tree, where
  // node's own timer only kills the process it spawned); superviseSync keeps
  // node's timer on as a backstop a minute later.
  const run = spawnEngineSupervised(CONFIG.resolvedBin || CONFIG.bin, codexArgs, {
    cwd: CONFIG.execDir,
    input: brief,
    encoding: 'utf8',
    timeout: CONFIG.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: engineEnv({ ORCHESTRA_ROLE: 'executor-codex-external' }),
  });
  const elapsed = Date.now() - startedAt;

  const att = {
    elapsed,
    stderr: run.stderr || '',
    stdout: run.stdout || '',
    class: classifyExit(run, elapsed),
  };

  // The audit runs on EVERY path — a dead engine's debris is exactly what the
  // Director needs to see before deciding what happens next.
  const after = treeFingerprint(CONFIG.execDir);
  const delta =
    before !== null && after !== null
      ? fingerprintDelta(before, after, CONFIG.integrityIgnore)
      : null;
  const audit = auditLines(
    delta,
    before !== null ? before.head : '',
    after !== null ? after.head : '',
    before !== null ? before.branch : '',
    after !== null ? after.branch : ''
  );

  // Prefer the clean final-message file; fall back to stdout if the flag was
  // a no-op on this version. A report is a report even when the exit status
  // was non-zero — the engine's output is the product, not its exit code.
  const report = readFileOr(lastMsgFile, '').trim();
  let body = report || (att.class.kind === 'ok' ? tail(att.stdout, 400).trim() : '');
  if (body && att.class.kind !== 'ok') {
    PREFLIGHT.push(
      att.class.headline + ', but a final report had already been written — using it (' +
        att.class.ran + ')'
    );
  }

  if (!body) {
    printUnavailable(
      att.class.headline || 'the engine produced nothing',
      'The engine died (or said nothing) before reporting. Attribution — who killed ' +
        'it, how long it ran against its cap, and what it last wrote — is in the ' +
        'ATTEMPT LOG below. The TREE AUDIT records what the attempt left behind.' +
        (att.class.kind === 'ok' || att.class.kind === 'exit'
          ? '\nAn engine that runs, exits, and changes nothing is also the signature of ' +
            'an incomplete Codex install: the sandbox helper is resolved by NAME, so a ' +
            'copy that is missing — or merely one directory too deep — leaves the sandbox ' +
            'unestablished and the run a no-op. Both lanes share one install; check and ' +
            'repair it with `node .claude/hooks/orchestra-review.js --doctor` before ' +
            're-dispatching.'
          : ''),
      att,
      audit
    );
    return;
  }

  // --- report integrity, check 1: the nonce echo. The brief requires the
  // engine to end its report with `REPORT INTEGRITY: <this run's token>`. A
  // resumed session, a replayed rollout, or a stale buffer cannot know the
  // token, so a body without it is treated as NO report from this run — the
  // discarded text is still shown, labelled untrusted, because the Director
  // must see what almost got relayed. The token must sit on the REPORT
  // INTEGRITY line itself: codex may echo the brief (where the token appears
  // on an instruction line, never in that composed form) into stdout, and an
  // echo must not count as an answer.
  if (!new RegExp('^REPORT INTEGRITY:\\s*' + RUN_NONCE + '\\s*$', 'm').test(body)) {
    printUnavailable(
      'report integrity check failed — the engine\'s report does not echo this run\'s token',
      'This run\'s token is ' + RUN_NONCE + '. The brief required the engine to end its\n' +
        'report with a `REPORT INTEGRITY: ' + RUN_NONCE + '` line, and the report the\n' +
        'runner captured carries no such line (or a different token). That is the\n' +
        'signature of a STALE report — a resumed Codex session or a replayed artifact\n' +
        'handing back some earlier run\'s final message — or of an engine that ignored\n' +
        'a mandatory output rule; either way the report cannot be attributed to this\n' +
        'run. The TREE AUDIT below is trustworthy regardless: the runner measured it\n' +
        'itself, in-process, around this launch. Use it to see what this attempt\n' +
        'actually did to the tree before deciding what happens next.',
      att,
      audit,
      body
    );
    return;
  }

  // --- report integrity, check 2: the report must not contradict the audit.
  // An engine that claims concrete CHANGES while the runner measured a
  // byte-for-byte untouched tree (no source paths, no generated churn, HEAD
  // unmoved) is describing some other tree — a stale report that happens to
  // carry the right token cannot exist, but an engine hallucinating work, or
  // reporting "already present" edits it never made, can. Skipped for
  // read-only dry runs, where no claim could have landed by design.
  const claims = changesClaims(body);
  // FIX (field, 2026-09-07): a ref/branch operation (e.g. `checkout -B`) is
  // not a file edit and must not be held against the tree audit — only a
  // path-shaped claim (`<path:line> — ...`) is evidence of one. The branch is
  // now part of what "untouched" means too, so a checkout that only moves the
  // branch (same commit) is caught as a measured change, not silently folded
  // into "the tree did not change at all".
  // FIX (Sol review round 4, 2026-09-07): a single-token head that git itself
  // resolves as a ref names no file, so pathClaims asks git per claim instead
  // of matching against a precomputed ref-name set.
  const pathedClaims = claims ? pathClaims(claims, CONFIG.execDir) : claims;
  const treeUntouched =
    delta !== null &&
    delta.source.length === 0 &&
    delta.generated.length === 0 &&
    before !== null && after !== null &&
    before.head === after.head && before.branch === after.branch;
  if (CONFIG.sandbox !== 'read-only' && pathedClaims && pathedClaims.length && treeUntouched) {
    printUnavailable(
      'report integrity check failed — the report claims edits the runner measured as never happening',
      'The report\'s CHANGES section claims ' + pathedClaims.length + ' edit(s):\n' +
        indent(pathedClaims.slice(0, 10).map((c) => '- ' + c).join('\n'), '  ') +
        (pathedClaims.length > 10 ? '\n  …and ' + (pathedClaims.length - 10) + ' more' : '') + '\n' +
        'but the runner\'s own before/after fingerprints show a tree that did not\n' +
        'change at all while the engine ran: no source paths, no generated churn,\n' +
        'HEAD and branch unmoved. A report and an audit that contradict each other\n' +
        'must never be relayed as a completed order. Treat the order as NOT executed.',
      att,
      audit,
      body
    );
    return;
  }

  // The Director parses the STATUS line; a report without one is a report the
  // loop cannot route. Never invent a status — flag it instead.
  if (!/^STATUS:\s*(DONE|PARTIAL|BLOCKED|CHECKPOINT)\b/m.test(body)) {
    body +=
      '\n\nRUNNER NOTE: the engine\'s report carries no STATUS: DONE | PARTIAL | ' +
      'BLOCKED | CHECKPOINT line. Treat this order as PARTIAL until the Director ' +
      'has read the report and the tree audit — do not assume DONE.';
  }

  printReport(body, audit);
}

try {
  main();
} catch (e) {
  // Never throw an unhandled error back at the launcher — degrade to
  // EXEC_UNAVAILABLE so a crash cannot read as anything else.
  try {
    printUnavailable('exec runner error', boundedDiagnostic((e && e.stack) || e, 16000));
  } catch (_) {
    process.stdout.write('STATUS: EXEC_UNAVAILABLE\n');
  }
} finally {
  teardownScratch();
}
