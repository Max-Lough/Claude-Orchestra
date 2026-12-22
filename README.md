# Orchestra

A transferable multi-agent harness for Claude Code. It casts the session model as a **Director** who never touches the code, and routes all actual work through a fixed company of specialist subagents — Claude models by default, plus an optional cross-vendor (OpenAI/Codex) lane for independent review and exceptional-case execution.

The Director is **hard-blocked by a PreToolUse hook** from editing files, running commands, or searching the codebase — delegation is enforced by the harness, not promised by a prompt. Subagents are unaffected by the block; only the leads are bound by a short company law (what a lead may write and which agents it may start); every other Orchestra agent is kept from starting agents by its own frontmatter — see "Company law for subagents". The guard is model-aware: Director law binds only when it identifies a director model (Fable or Opus) at the helm; any other session model runs as plain Claude Code, with no denials. Two authoring carve-outs let the Director write **plan files** (markdown under `.claude/plans/`) and **memory files** (`CLAUDE.md`/`CLAUDE.local.md`, auto-memory) itself — both are Director thinking, not execution — but the managed `<!-- ORCHESTRA:BEGIN/END -->` block inside `CLAUDE.md` stays off-limits even there.

This is the **3.0 protocol**: a compact, legacy-only harness. The 2.0 control plane (tickets, a router, class registry, verifier, quartermaster, the `roster: "new"` project mode) is gone — see [`CHANGELOG.md`](CHANGELOG.md) and "Migrating from 2.x" below. What's left is `ORCHESTRA.md` (the protocol, ~90 lines), eight Claude agents, three bundled skills, a session-model guard, and the optional `codex` pack.

## Install, update, uninstall

**A project still carrying a 2.0 `roster: "new"` install must be uninstalled first, from a pinned checkout.** The 3.0 installer refuses outright rather than writing into a ticketed 2.0 project it can't safely migrate:

```bash
git checkout v2.5.0-final
node install.js "<project>" --uninstall
git checkout main   # or your branch — back to the 3.0 installer
```

Only after that clean uninstall does 3.0 install normally. (A plain legacy 2.x project — no `roster` key, or `roster: "legacy"` — upgrades in place; see below.)

```bash
git clone https://github.com/Max-Lough/Claude-Orchestra.git
cd Claude-Orchestra
node install.js /path/to/your/project                    # core harness only
node install.js /path/to/your/project --packs codex       # with the OpenAI/Codex pack
```

PowerShell: `.\install.ps1 "C:\path\to\project"` (`-Packs codex`, `-Specialists <names>`, `-Uninstall`). POSIX: `./install.sh /path/to/project`.

### Install beside Codex-Orchestra

Both harnesses may be installed in the same project, in either order:

```bash
node /path/to/Claude-Orchestra/install.js /path/to/project --packs codex
node /path/to/Codex-Orchestra/install.js /path/to/project --packs claude
```

Their owned surfaces do not overlap: Claude-Orchestra owns `.claude/`, its
managed block in `CLAUDE.md`, and its root `.mcp.json` registration;
Codex-Orchestra owns `.codex/`, the bundled `.agents/skills/orchestra-*`
skills, and its managed block in `AGENTS.md`. Updating or uninstalling either
harness leaves the other's files and managed block unchanged.

Cross-family child processes are isolated from the other installed Director.
Claude-Orchestra's Codex review, execution, and cross-compare runners set an
external-worker role and launch Codex with project hooks disabled and project `AGENTS.md`
discovery capped at zero. Codex-Orchestra's Claude review runner uses Claude's
restricted safe mode. The repository-wide `ORCHESTRA_PAUSE=1` environment
switch pauses both harnesses by design; `.claude/orchestra.pause` and
`.codex/orchestra.pause` remain harness-specific.

The installer is **idempotent** — re-run it anytime to update a project to the latest master. It copies `agents/*.md`, the bundled skills, `hooks/orchestra-guard.js`, and any named pack's files into `.claude/`; stamps `ORCHESTRA.md` with the harness version; merges its PreToolUse hook entry and git permission grants into `.claude/settings.json`; ensures `CLAUDE.md` imports the protocol inside `<!-- ORCHESTRA:BEGIN/END -->` markers; and records the pack/specialist selection in `.claude/orchestra-install.json` so a later plain re-run refreshes exactly that selection rather than dropping it. Pass `--packs`/`--specialists` again only to *change* the selection (`--no-packs` removes a pack's files; a pack no longer named is deselected the same way).

**Before writing or copying anything**, an existing `.claude/orchestra.json` is preflighted: `roster: "new"` refuses the install with the message above; otherwise the installer scrubs exactly the deprecated 2.0/model-routing keys (`roster`, `rosterGeneration`, `seats`, `projectId`, `installedHooks`, `installedStore`, `installedFiles`, `verifier`, `reviewEngine`, and `codex.execModel`/`codex.execEffort`/`codex.execLightModel`) and leaves every other key in place — the file is re-serialised (two-space JSON) in the process, so the scrub preserves those keys' values, not the original bytes around them. An orphaned `.claude/orchestra/` runtime directory (2.0's ticket store/ledger) is reported, never deleted.

**Permission grants.** The installer merges `Bash(git add:*)`/`Bash(git commit:*)` into `permissions.allow` — subagents don't see your conversation, so a work order relaying "the user asked me to commit" isn't authorization the permission classifier can see natively; it needs a settings-level grant. `git push` stays opt-in: `node install.js <project> --grant-push` adds exactly two exact-match invocations (`Bash(git push origin HEAD)`, `Bash(git push -u origin HEAD)`) together with a `permissions.deny` counterweight covering `--force`/`-f`/`--delete`/`--mirror`/`--prune` and refspec forms — an allowlist of exact strings, never a `:*` prefix. `--grants-local` writes the same grants to `.claude/settings.local.json` (git-ignored, per-developer) instead of the shared `settings.json`. `--uninstall` removes exactly the grant(s) this installer tracked, from the file it tracked each one in (`installedPermissions`/`installedDeny` in `.claude/orchestra.json`) — but tracking only exists once something caused `.claude/orchestra.json` to be written (`--grant-push`, or a project already tracked from an earlier run). A plain install with no `--grant-push` writes no manifest, so `--uninstall` falls back to removing the known grant strings by **exact match** — including one you added yourself before installing, with one exception: list it in `userOwnedPermissions` inside `.claude/orchestra.json` *before* you install, and that exact string is excluded from both the tracked and the fallback removal. Without that entry, a pre-existing identical string does not survive uninstall; this is a known limitation of the untracked-fallback path, not by-design preservation. These grants are **session-wide**, not scoped to whichever agent is running — they also reach the main session whenever the guard is not actively enforcing (a non-director model, an undetermined first turn, or a paused session).

**Uninstall:**

```bash
node install.js "<project>" --uninstall
```

Validates `settings.json`, `settings.local.json`, `.mcp.json`, and `orchestra.json` first — malformed JSON refuses the whole uninstall before anything is deleted (`--ignore-manifest` skips reading `orchestra.json` specifically, for a manifest too broken to parse). Removes, in order: the tracked git permission grants, the guard hook entry and any pack's MCP registration, then the copied files — agents, hooks, protocol, the core `orchestra-*` skills, every pack's files. `.claude/orchestra.json` itself is left in place (delete it yourself if you don't want it). Removal is by known filename, not by authorship: every agent/hook/skill/protocol file the harness knows the name of comes out from under `.claude/` whether or not this installer put it there, so a hand-authored file that happens to share one of those names is removed too — only a file under a *different* name is left alone. See the follow-ups list in `plans/port-3.0/reverse-port-3.0-plan.md` for the planned fix (F2).

**Finding and updating installs across repos — `--scan`.** Run from the master (it needs the current `VERSION` and the files to stamp):

```bash
node install.js --scan ~/code             # report: which installs are behind?
node install.js --scan ~/code --update    # ...and bring the stale ones up
```

A project counts as an install when it has `.claude/ORCHESTRA.md`. Each stale project is updated by spawning `node install.js <project>` against it — the identical path you'd run by hand — so its own recorded pack/specialist selection survives; `--scan` refuses `--packs`/`--specialists`/`--uninstall` for that reason (one selection applied across many projects would silently rewrite choices they made separately). An install stamped by a *newer* master than the one you're scanning from is reported and skipped, never downgraded. Exit codes: `0` when nothing reachable is behind, `1` otherwise — usable as a check. `--depth <n>` bounds the walk (default 6).

**Frontmatter lint — `--lint`.** Claude Code drops an agent/skill `.md` whose YAML frontmatter fails to parse **silently** — no error, the agent simply never registers:

```bash
node install.js --lint            # lint every .md with frontmatter in this master
node install.js --lint <dir>      # ...or in any directory
```

Every install runs this over everything it's about to copy and refuses before copying anything on an error. Installed `.md` files are normalized to LF and a scoped `.claude/.gitattributes` is stamped when the project has none, so a later `autocrlf` re-checkout can't re-break what the lint approved.

**Specialists.** A specialist is a domain-tuned executor — identical law to `executor`, plus preloaded playbooks via `skills:` frontmatter. Mint one from `agents/specialists/_TEMPLATE.md`; install per project with `--specialists <name>[,<name>]` (`modeler.md` ships as a worked Blender/Godot example). `--no-specialists` removes them.

## Activation (ORCHESTRA.md §1)

Mode is session-model only, determined silently on the session's first beat:

- **Fable or Opus → DIRECTOR MODE.** The session decomposes, decides, delegates, reviews, and reports; it never edits, searches, or runs commands itself.
- **Sonnet, Haiku, or anything else → NORMAL MODE.** An ordinary Claude Code session — no denials, no dormancy announcement, no pause file required.

The guard applies the same positive-evidence rule independently: it reads the session transcript and enforces Director law only once it identifies Fable or Opus; an undetermined model (no assistant turn yet, an unreadable transcript) fails open to NORMAL MODE. A mid-session `/model` switch is picked up one turn later.

## The company (ORCHESTRA.md §2)

| Role | Agent | Model | Purpose |
|---|---|---|---|
| Director | this session | Fable / Opus | decompose, decide, arbitrate, synthesize, talk to the user; never implement |
| Lead | `lead` / `lead-xhigh` | Opus high / xhigh | a mini-director for one chartered sub-goal: plans, routes, reviews and fixes inside its charter, returns a short report; never edits code |
| Fable lead ‡ | `lead-fable` | Fable high | the same lead law on Fable; chartered only on user request |
| Scout | `scout` | Haiku | read-only *where/what* mapping; cheap, fan out freely |
| Detective | `detective` | Opus | read-only *why/how* investigation; one question per case, evidence chains, confidence grade |
| Mechanical executor | `executor-mechanical` | Sonnet, high | airtight orders that are not fully spelled out, and every round after a Haiku strike |
| Haiku mechanical executor | `executor-mechanical-haiku` | Haiku, high (trial) | **first rung** for spelled-out mechanical orders: commit/push a known file list, worktree prep, apply a given diff, run a named test set; one strike, then `executor-mechanical` |
| Bounded executor | `executor-bounded` | Sonnet, high (trial) | **the default for small logic fixes** whose done-criteria a named test can observe |
| Executor | `executor` | Opus, medium | ordinary code (UI and netcode included) when Sol is not the executor lane; where an order goes when its route is in doubt |
| Heavy executor | `executor-heavy` / `executor-heavy-xhigh` | Opus high / xhigh | the same model at more effort. `executor-heavy`: visual, VFX and port-build work, and hard orders. `executor-heavy-xhigh`: foundational plumbing and double bounces only |
| Principal executor † | `executor-codex-principal` | GPT-6.2 Astra, xhigh | **the top rung of the default ladder** — exceptional orders: many coupled moving parts, an approach the plan cannot settle, or a second bounce at the Opus heavy tier |
| Principal executor | `executor-principal` / `executor-principal-max` | Opus, xhigh / max | the same exceptional work on the Anthropic side; the top rung whenever the Astra rung is unavailable, or when you name it |
| Fable executor ‡ | `executor-fable` / `executor-fable-xhigh` | Fable high / xhigh | the same exceptional work on Fable; user request only |
| Sol executor †‡ | `executor-codex-heavy` | GPT-6.2 Sol, high | the cheaper cross-vendor executor: ordinary code and visual work under `executorEngine: "codex"`, otherwise user request only |
| Luna executor †‡ | `executor-codex-luna` | GPT-6 Luna, xhigh | a lighter cross-vendor executor; user request only |
| Reviewer | `reviewer` | Opus, fresh context | fallback review; primary review of Codex-authored work |
| Sol reviewer † | `reviewer-codex` | GPT-6.2 Sol | default independent review of Claude-authored campaign work |
| Cross-compare architects † | `architect-claude-xhigh`/`-max` / `architect-codex` | Fable / GPT-6.2 Astra (xhigh or max, matched) | independent plans, cross-critique, revision (`/cross-compare-plan`) |
| Plan synthesizer † | `plan-synthesizer` | Opus, fresh/blind | adjudicate revised plans without lane identity |

**Claude models are always the latest.** Every Claude agent names a family alias (`opus`, `sonnet`, `haiku`, `fable`), never a version, so a new release reaches every agent through Claude Code itself, with no Orchestra update. Keep Claude Code current: a new model can need a newer CLI (Opus 5.6 and Sonnet 5.6 need 2.1.354). Two things can hold an agent back: a session started on an exact older version (an `opus` agent under a `claude-opus-5-5` session also runs 5.5, so start sessions with the alias), and the `ANTHROPIC_DEFAULT_*_MODEL` variables, which are also the way to pin a version on purpose. On Bedrock, Google Cloud and Foundry an alias can resolve to an older version than on the Anthropic API.

‡ **User request only** — never chosen by a routing rule. These run when you name them. `executorEngine: "codex"` is the durable form of that request for the Sol executor alone; the Fable and Luna executors run only when you name them.

† Installed only with the optional `codex` pack. Without it the Opus principal rung (`executor-principal`, `executor-principal-max`) is the top, and the Director says in one line that Astra did not run. Review falls to fresh-context Opus, and the harness reports the missing cross-family lane plainly rather than degrading silently. Projects may add **specialist executors** (see "Specialists" above) — route only to agents that actually exist in the project (`/orchestra-status` lists them).

Recon has two deliberately-routed tiers: `scout` (Haiku) for cheap *where/what* fan-out, `detective` (Opus) for *why/how* questions where fact-gathering can't be separated from reasoning. A scout `UNKNOWN` that survives one re-probe becomes a detective case, never a third scout mission.

## The `codex` pack — Sol review and the Astra principal rung

The `codex` pack (`--packs codex`) is the harness's optional cross-vendor surface — everything that talks to OpenAI, in one bundle. Since 3.2.0 it is **not purely additive**: its Astra executor is the top rung of the default ladder, so installing or removing the pack changes where escalated work goes.

- **Review is cross-family by default — the first goal of the review lane.** `reviewer-codex` (Sol) reviews Claude-authored campaign work; Codex-authored work (an Astra, Sol or Luna executor's order) goes to the fresh-context Opus `reviewer`, so author and reviewer always sit on different vendors — there is no `reviewEngine` switch to configure. The runners enforce it mechanically: the engine child runs with every MCP server in the Codex config disabled and the apps connector off (`codex.engineMcp`, default `strip`), and a verdict that names a Claude engine as its author is stamped `⚠ CROSS-FAMILY BREACH` rather than relayed as cross-family. Docs-only work is the exception — a prose-only diff routes to `reviewer` either way (see below).
- **`executor-codex-principal` (GPT-6.2 Astra, xhigh) is the top rung of the default executor ladder** — not a side lane. `executor` → `executor-heavy` → Astra, one rung per double bounce, so escalation crosses the vendor line at the top. `executor-codex-heavy` (Sol, high) is the cheaper cross-vendor executor and `executor-codex-luna` (Luna, xhigh) a lighter one; both are **user request only**, except that `executorEngine: "codex"` routes ordinary code and visual work to Sol. See "Executor steering" below.
- **`/cross-compare-plan`** runs a two-architect planning session — a fresh-context Claude architect and the GPT lane (Astra, xhigh effort, read-only) draft independently from one shared brief, cross-critique, revise, and a blind Opus synthesizer merges the strongest final plan, with a default post-synthesis cross-family audit. See [`packs/codex/skills/cross-compare-plan/SKILL.md`](packs/codex/skills/cross-compare-plan/SKILL.md).
- **Every Codex-lane order goes to a fresh engine.** An `orchestra_exec` call has no memory of any earlier round, so prior reports and findings must be pasted into the order, never referenced by round; a launcher started in a git worktree passes that directory as `cd`, since the runner otherwise can't see where the launcher is running.

**Prerequisites.** Install the [Codex CLI](https://developers.openai.com/codex/) and authenticate it (`codex login` or `OPENAI_API_KEY`). Approve the project's `orchestra-engine` MCP server on first launch — until then every cross-vendor lane reports unavailable. Check the install any time, without running a review:

```bash
node .claude/hooks/orchestra-review.js --doctor
```

It resolves the real `codex` binary, names the install layout, verifies the helper files that must sit directly beside it (three names on Windows: `codex-command-runner.exe`, `codex-resources`, `codex-windows-sandbox-setup.exe`), repairs what it can, and prints the exact fix for what it cannot. `orchestra-review.js` implements the check but it covers the install both lanes (review and the Sol executor) share — one check, not two. The installer runs it once when the `codex` pack is selected.

**Reliability, briefly.** A committed change under review is checked out into a throwaway git worktree outside the repository (`--base-ref`/`--head-ref`, passed whenever the change is committed) — a live tree that has moved past the reviewed commit sends an agentic reviewer into an unresolvable `fatal: path exists on disk, but not in <sha>` loop that burns the whole budget. Parallel executors always use separate worktrees for the same reason. That checkout is LOCKED for the life of the review, so a second review running against the same repository cannot unhook it with `git worktree prune` — the failure that cost a whole review to `fatal: not a git repository`. A failed run never wears the engine's name (`REVIEW ENGINE: NONE` / `EXEC ENGINE: NONE`, not the vendor's); one bounded internal retry in a fresh checkout reports as ONE outcome with `FINALITY:`; `codex.doNotRun`/`--no-tests` are hard prohibitions, not polite requests (and a prohibition written into the work order binds the reviewer too — the brief says so, but the flags are what the engine is actually held to); and an attempt killed before it wrote a verdict still reports the last of what it had streamed, labelled as a lead, never as a result. Full detail: [`packs/codex/README.md`](packs/codex/README.md).

## Review, campaigns, and fail-loud fallback (ORCHESTRA.md §5)

A **campaign** is one contiguous user goal from INTAKE through its final REPORT — it may span several related executor orders or commits, and ends before any handoff, merge, release, deploy, or switch to an unrelated goal. Every campaign must receive **at least one** independent review, and by default it gets exactly one: the Director batches related completed goals into one cross-family review over the campaign's cohesive diff, run before the earliest campaign-ending event. Every review pays a fixed cost whatever its size, so an order is reviewed on its own only when later orders build on it, when deliverables are heterogeneous, or when you ask. A batch is one cohesive diff, names every included goal, and uses exact base/head refs when committed — commit before review, pass `head_ref` by default, never review a moving tree.

**Fix orders sweep the class, not the instance.** A reviewer lists every sibling of a finding it can see; the executor that takes the fix order, at any rung, searches its scope for the rest, fixes them all, and reports a `CLASS SWEEP`. The field ledger's longest REVISE chains were one sibling per round, fixed one at a time.

Routing follows the author's vendor: Claude-authored work goes to `reviewer-codex` (Sol) when the `codex` pack is installed; Codex-authored work goes to the fresh-context Opus `reviewer`. A reviewer returns `APPROVE`, `REVISE`, or `REVIEW_UNAVAILABLE` and never fixes the change itself.

**Docs-only campaigns don't need the cross-family lane.** When the whole diff is prose — README, CHANGELOG, comments, user docs, plans — and touches no code, config, dependency, or agent/skill/protocol instruction file, the review goes to the fresh-context Opus `reviewer`. The gate is unchanged: every campaign is still reviewed, and the reviewer verifies the docs-only claim from the diff before accepting it. Only the lane relaxes, so an unavailable Sol lane raises no alarm for that campaign and the verdict carries no fallback banner. Agent, skill, and `ORCHESTRA.md` edits are behavior changes, not docs — they route by author vendor like code.

**If the pack isn't installed**, the Director says so once in the final REPORT and uses `reviewer` — no alarm, this is the expected shape for a Claude-only install. **If the Sol lane is installed but can't run for any reason**, the Director shows this line immediately, not just at review time:

> ⚠ CROSS-FAMILY REVIEW UNAVAILABLE — Sol did not review this campaign: `<reason>`. Falling back to fresh-context Anthropic review; work continues.

Then it runs `reviewer` in fresh context, repeats the alarm in the campaign's final REPORT with the fallback verdict and commands actually run, and never describes the campaign as Sol-reviewed. `reviewer`'s own fallback verdict opens with `⚠ CROSS-FAMILY REVIEW FALLBACK — Sol did not review this campaign; this is a fresh-context Anthropic fallback.` This is why `orchestra_doctor` runs once at INTAKE when the pack is installed — so an unavailable Sol lane surfaces at the start of a campaign, not its end. Full text: `ORCHESTRA.md` §5.

## Leads

A long campaign fills the Director's context with every executor report, scout audit and review verdict. A **lead** takes one large sub-goal off its hands: an Opus mini-director that plans the work orders, routes executors, runs scouts and cross-family reviews, drives fix rounds, and returns a report of about 25 lines. The Director keeps the end goal, watches for drift and runaway work, and integrates.

- **When.** A sub-goal of three or more work orders, or one that needs its own review cycle. Below that, the Director directs flat as before. `lead` (Opus, high) is the default tier; `lead-xhigh` is for the hardest goals; `lead-fable` (Fable, high) runs only when you ask for a Fable lead, for one charter or for the session. The Director writes a LEAD CHARTER (`/orchestra-plan` has the template) with at most 8 chartered orders.
- **Watching without listening.** A lead runs in the background and sends nothing until it returns. It overwrites `.claude/plans/leads/<name>/status.md` at every milestone, and the Director reads it on a `CronCreate` check-in (default every 45 min) while any lead runs.
- **Runaway safeguards, four layers.** The lead's own return triggers, including plan-growth (above +2) and rework-budget caps; the guard's budget clock, which forces a CHECKPOINT every segment ("Company law for subagents"); `maxTurns: 60` in the lead's frontmatter; and the Director's check-in.
- **Review.** Leads review their own work per charter, routed by author vendor. A campaign with two or more leads ends with one Director integration review aimed at the seams between them.
- **Interactive only.** Headless runs drop background work after 10 minutes, and cron needs an open session, so leads are not for `-p` runs.

## Executor steering

**Routing trial (pre-Early-Access).** Each order is routed by its kind at PLAN time, and no agent promotes itself. Leads apply the same table. The trial is re-evaluated after Early Access against the ledger's cheap-rung column.

| Order | First rung | After a bounce |
|---|---|---|
| **Spelled-out mechanical**: commit/push a known file list, worktree prep, apply a given diff, run a named test set | `executor-mechanical-haiku` (Haiku, high) | one strike (BLOCKED, PARTIAL or REVISE) → `executor-mechanical` (Sonnet, high) |
| **Airtight but not spelled out**: a rename ripple, a codemod, a well-trodden test addition | `executor-mechanical` (Sonnet, high) | `executor` |
| **Small logic fix** whose done-criteria a named test can observe | `executor-bounded` (Sonnet, high) | `executor` |
| **Ordinary code**, UI and netcode included | `executor-codex-heavy` (Sol) † when `executorEngine: "codex"`; otherwise `executor` (Opus, medium) | up the ladder |
| **Hard but not foundational**: algorithmically hard cores, coupled cross-subsystem changes, risk-first probes | `executor-heavy` (Opus, high) | `executor-heavy-xhigh` |
| **Visual, VFX, port builds** | `executor-heavy` (Opus, high), or Sol under `executorEngine: "codex"` | `executor-heavy-xhigh`, only after a bounce |
| **Foundational plumbing** with long-term performance impact: tick loops, replication, rendering and bake pipelines, data contracts | `executor-heavy-xhigh`; a principal-shaped one goes to `executor-codex-principal` † (Astra), or `executor-principal` when Astra is unavailable | ORCHESTRA.md §3.5 |

**The xhigh and principal rungs are reserved** for foundational plumbing at PLAN time and for double bounces. Visual work reaches `executor-heavy-xhigh` only after a bounce at its first rung.

**Route by what the order leaves open, not by how big the diff is.** A two-line change with an unresolved question is ordinary code. A thousand-line codemod with an airtight spec is mechanical. Between `executor` and `executor-heavy` the model doesn't change, only the effort.

**The Haiku rung takes the change itself.** The order names the exact files and the exact edit, names checks that exercise it, touches one subsystem (rough guide: ≤10 files), and is not an escalation, a fix order carrying reviewer findings, or a class sweep. In doubt → `executor-mechanical`.

**The bounded rung asks one more question: can the order's own checks see whether the change is right?** Sonnet carries an open *how* well and an unobservable *right* badly. In its 2026-09/10 field trial as the default executor (on Sonnet 5.5), all three REVISE rows were confident claims about behavior no check had exercised. So the order names its checks, touches at most two named subsystems, and never rests on rendering or visual equivalence, caching or invalidation, concurrency or timing, hostile input or server-side validation, a contract with another process, or a data migration. In doubt → ordinary code. The order states its routing basis, so a bounce can be read against it.

The escalation chain is `executor-mechanical-haiku` (one strike) → `executor-mechanical` → `executor` → `executor-heavy` → `executor-heavy-xhigh` → Astra, one rung per double bounce (ORCHESTRA.md §3.5), so the ladder crosses the vendor line at the top. `executor-bounded` sits beside this chain, not on it: it is never an escalation target. Its fix rounds stay with it, as on any rung (ORCHESTRA.md §8.5); an order that bounces off it twice, or that it or a review shows was mis-routed, goes to `executor`. A principal order names any decision it delegates and the bounds on it; the principal records the choice under DECISIONS. Like every rung, it sweeps the whole class of each reviewer finding rather than the cited instance.

**Everything else on the bench is user request only.** The Fable executors (`executor-fable`, `executor-fable-xhigh`), the Sol executor (`executor-codex-heavy`) and the Luna executor (`executor-codex-luna`) are installed and fully functional, but no routing rule reaches them except the Sol rows above, which apply only under `executorEngine: "codex"`. They run when you name them in conversation. The Sol executor also runs when `executorEngine: "codex"` in `.claude/orchestra.json` makes the Codex lane this project's executor lane — the durable form of the same request. That lane means Sol alone: the Fable and Luna executors run only when you name them, and nothing escalates or substitutes into them. The Director never promotes an order into them on its own judgment.

**If the Astra rung is unavailable** — the `codex` pack isn't installed, or the lane can't run — the Opus principal rung is the top: principal-shaped orders go to `executor-principal` (Opus, xhigh) at PLAN time, and a double bounce at `executor-heavy-xhigh` escalates to `executor-principal-max` (Opus, max), since escalation adds effort. The Director says in one line that Astra did not run and names it in the REPORT. Opus-principal work is Claude-authored, so it still goes to Sol review. Fable runs only when you ask for it: start the Director on Fable, name `executor-fable` / `executor-fable-xhigh`, or run `/cross-compare-plan`, whose Claude architects are Fable by design.

**Escalating past the heavy tier flips the review lane.** An Astra-executed order is Codex-authored, so its review goes to the fresh-context Opus `reviewer` rather than to `reviewer-codex` — the cross-family rule (ORCHESTRA.md §5) working as intended, not a fallback, and it carries no alarm.

A Codex executor's `STATUS: EXEC_UNAVAILABLE` is not a completed order — read its `TREE AUDIT`, have a scout confirm the tree, then route the order to the appropriate Claude executor and say so.

## `.claude/orchestra.json` schema

Absence of the file means all defaults; unknown keys are preserved and ignored, so project-owned extensions survive an update. A broken `orchestra.json` disables only itself — the default guard blocklist still applies.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `executorEngine` | `"claude"` \| `"codex"` | `"claude"` | Durable form of the user request that makes the Codex lane this project's executor lane (the only routing-free way to reach `executor-codex-heavy`; under it, ordinary code and visual work start on Sol, ORCHESTRA.md §2). Never selects `executor-codex-luna`, which runs only when the user names it. Does not affect the default ladder's Astra rung, which is always live when the pack is installed. |
| `verification` | object | absent | Optional canonical verification manifest (below). |
| `verification.full` / `.lint` | string \| `null` | `null` | Full-suite / lint command. |
| `verification.shards` | string[] | `[]` | Independent suite commands. |
| `verification.protected` | string[] | `[]` | Suites that may not be weakened or skipped. |
| `directorBlockedPatterns` | string[] (globs) | `[]` | Additional tools blocked while a Director is active; a rejected entry fails the guard closed. |
| `directorAllowedTools` | string[] | `[]` | Exact built-in tool names removed from the default Director blocklist. |
| `directorPlanPatterns` | string[] (globs) | `[]` | Additional Director-owned plan paths (beyond `.claude/plans/*.md`). |
| `directorMemoryPatterns` | string[] (globs) | `[]` | Additional Director-owned memory paths (beyond `CLAUDE.md`/`CLAUDE.local.md`/auto-memory). |
| `leads.maxMinutes` | number | `120` | A lead's segment budget in minutes; past it the guard denies the lead's next dispatch with a checkpoint instruction. |
| `leads.maxDispatches` | number | `20` | A lead's segment budget in dispatches (`Agent` calls plus `SendMessage` resumes). |
| `installedPermissions` | `{file,entry}[]` | `[]` | Installer-owned `permissions.allow` entries; present only when tracking is active. |
| `installedDeny` | `{file,entry}[]` | `[]` | Installer-owned `permissions.deny` entries. |
| `userOwnedPermissions` | string[] | `[]` | User claims exempting an exact permission string from installer cleanup. |
| `codex` | object | `{}` | Runner overrides below (requires the `codex` pack). |
| `codex.reviewModel` | string | `"gpt-6.2-sol"` | Sol review model. |
| `codex.reviewSandbox` | string | `"workspace-write"` | Codex sandbox for review. |
| `codex.reviewTimeoutMs` | integer | `5400000` | Per-attempt review wall-clock cap. Sol reviews ran 12–39 minutes in the field ledger (20.7 min average over 78 runs), with 9–10 of those minutes spent on the cold worktree import every attempt. |
| `codex.execHeavyModel` | string | `"gpt-6.2-sol"` | Heavy-rung model — the user-request-only Sol executor. |
| `codex.execHeavyEffort` | string | `"high"` | Heavy-rung reasoning effort. |
| `codex.execPrincipalModel` | string | `"gpt-6.2-astra"` | Principal-rung model — the default ladder's top rung. |
| `codex.execPrincipalEffort` | string | `"xhigh"` | Principal-rung reasoning effort. Astra's ladder is `low`/`medium`/`high`/`xhigh`/`max` — it has no `none`. |
| `codex.execLunaModel` | string | `"gpt-6-luna"` | Luna-rung model — the user-request-only Luna executor. |
| `codex.execLunaEffort` | string | `"xhigh"` | Luna-rung reasoning effort. |
| `codex.execSandbox` | string | `"workspace-write"` | Codex sandbox for execution. |
| `codex.execTimeoutMs` | integer | `7200000` | Execution wall-clock cap. The comparable executor rungs averaged 29.5–31.1 minutes in the field ledger, and this lane is never auto-retried. |
| `codex.idleMs` | integer | `1500` | Live-tree settle window shared by both lanes; `0` disables. |
| `codex.helpersDir` | string | `""` | Known-good Codex helper files, mirrored in before each run. |
| `codex.worktreeRoot` | string | OS temp dir | Root for a pinned review's throwaway worktree; must be outside the repo. |
| `codex.gitConfigIsolation` | boolean | `true` | Hand the review/execution process a scratch global git config that carries a copy of your real one (credential helpers, LFS filters, identity carry across) and overrides only the excludes/attributes probing. |
| `codex.reviewRetries` | integer | `1` | Extra retryable review attempts (max 3). |
| `codex.authProbe` | boolean | `true` | Run the fast Codex availability probe before the real attempt. |
| `codex.probeTimeoutMs` | integer | `180000` | Cap for that probe. |
| `codex.worktreeWarmupCmd` | string | `""` | Optional command run in a pinned worktree before the integrity baseline. |
| `codex.worktreeWarmupTimeoutMs` | integer | `1800000` | Cap for the warmup command. The old `300000` was below the 9–10 minute cold import it capped. |
| `codex.worktreeCache` | string[] \| `false` | auto: `[".godot"]` when `project.godot` is present, else none | Git-ignored, project-relative directories carried from one pinned review to the next so the import starts warm instead of cold. `false` or `[]` turns it off. |
| `codex.integrityIgnoreDefaults` | boolean | `true` | Include the built-in generated-artifact ignore list. |
| `codex.integrityIgnore` | string[] | `[]` | Additional tree-audit ignore patterns. |
| `codex.helperSiblings` | string[] | Windows: the three names above; else `[]` | Files the Codex install must carry directly beside its executable. |
| `codex.requireHelperSiblings` | boolean | `false` | Fail availability checks if a configured sibling is still missing. |
| `codex.doNotRun` | string[] | `[]` | Commands forbidden to the review and execution runners. |
| `codex.engineMcp` | string | `"strip"` | `strip` disables every MCP server in the user's Codex config (plus the apps connector) for the engine child in every lane; `inherit` leaves it alone. |
| `codex.crossplanModel` | string | `"gpt-6.2-astra"` | GPT cross-compare architect model. |
| `codex.crossplanEffort` | string | `"xhigh"` | GPT architect reasoning effort. |
| `codex.crossplanTimeoutMs` | integer | `3600000` | Wall-clock cap per cross-compare phase. |
| `codex.crossplanWeb` | boolean | `true` | Permit web research in the GPT architect lane. |

Settings resolve **flag > environment > `.claude/orchestra.json` > default**; every verdict header names the value actually applied and where it came from.

### The `verification` manifest

Executors run it, the review runners inject it into their briefs, and a fallback review judges pasted verification against it — the canonical command set for every verifier in the project, written once by a verification-profile micro-order and reused thereafter:

```json
{
  "verification": {
    "full": "npm test",
    "lint": "npm run lint",
    "shards": ["npm test -- unit", "npm test -- integration"],
    "protected": ["npm test -- integration"]
  }
}
```

Verification is deliberately paid twice — the executor verifies, the reviewer independently re-verifies — and that redundancy is never trimmed (ORCHESTRA.md §8). Only a provably inert round (docs/comments/formatting, zero behavior impact) may narrow to lint plus targeted checks; whoever reviews it verifies inertness from the diff first.

### Plan and memory files, and the pause switch

The Director may `Write`/`Edit` markdown directly under `.claude/plans/` (the plan is its own artifact — routing it through an executor loses fidelity) and edit `CLAUDE.md`/`CLAUDE.local.md`/auto-memory directly (a memory entry distills the current conversation, which only the Director holds) — both fenced by symlink-resolved containment and hardlink checks, and the managed `<!-- ORCHESTRA:BEGIN/END -->` block always survives an edit intact. `directorPlanPatterns`/`directorMemoryPatterns` add further glob-matched locations.

Pause the harness for a plain session (a quick one-liner, debugging the harness itself) with `.claude/orchestra.pause` or `ORCHESTRA_PAUSE=1` — **out-of-band only**: in a Director session (Fable or Opus identified) the guard denies any tool call that would create or edit that file, from the Director or its subagents; a NORMAL-mode session is not policed, except that a lead's write to it is always denied (company law, by type). Create it yourself, in your own terminal.

### Company law for subagents

Who may start agents is settled in two places. Frontmatter does what it can express: every Orchestra agent except the leads disallows `Agent` (or lists tools without it), and the leads' `tools:` list has no Bash, PowerShell, Grep or Glob. The guard adds what frontmatter cannot express — a lead's write scope and which types a lead may start (an `Agent(type)` allowlist in a subagent definition is ignored) — because settings-level hooks fire inside subagents and name the calling agent's type. These rules key on the agent type alone, independent of the Director-model check; a genuine pause file stands them down.

- **Leads never edit code.** A `lead`, `lead-xhigh` or `lead-fable` may `Write`/`Edit` only `.md` files under `.claude/plans/leads/` (its status file and ledger), with the plan carve-out's symlink and hardlink containment, and never the pause file.
- **A lead dispatches only its team:** `scout`, `detective`, every executor rung up to `executor-codex-principal` and `executor-principal-max`, the Sol executor `executor-codex-heavy` (so a lead applies the Director's routing table), the Luna executor `executor-codex-luna` (still user request only, carried by the charter), `reviewer` and `reviewer-codex`. Never another lead, a Fable executor, or a planning lane. A `model` or `effort` override is denied, as is `isolation: "remote"` and an explicit `run_in_background: true`. Children run in the background and each report wakes the lead; Claude Code 2.1.295's interactive `Agent` tool has no `run_in_background` field, so a missing field, `false` or `"false"` is allowed.
- **A lead's budget clock forces check-ins.** The guard keeps one file per lead, `.claude/orchestra-leads/<agent_id>.json`, created on its first dispatch. It counts the lead's dispatches by agent type, per segment and over its lifetime, with a lead's `SendMessage` counted as `resume`. Once a segment passes `leads.maxMinutes` (default 120) or `leads.maxDispatches` (default 20), the lead's next `Agent` or `SendMessage` is denied: `Orchestra: lead budget crossed (…). Write your status file and return STATUS: CHECKPOINT now.` The state file must resolve inside the project, so a link at that path fails the clock open instead of writing elsewhere, and uninstall removes the directory. A main-session `SendMessage` to the lead's agent id starts a fresh segment and keeps the lifetime counts, which the Director checks against the lead's reported orders and rework. The clock never keys on `SubagentStart`, which also fires whenever a child's reply wakes the lead. Any state error fails open. No new hook registration is needed, because the guard's existing `PreToolUse` entry sees every call.
- **Every subagent has a context gauge.** On each subagent tool call the guard reads the tail of that agent's own transcript and writes `.claude/orchestra-context/<agent_id>.json`: `type`, `context` (prompt tokens of its latest turn), `peak`, `compactions` (a drop below half the last reading), and `updated`. The Director reads it to choose between resuming a lead or executor and relaunching it fresh (ORCHESTRA.md §2 "Resume or relaunch"). The gauge never decides a call, fails open on any error, resolves inside the project like the clock, and is removed on uninstall.

## Ledger and plans

Keep a visible task list for multi-step work, and keep `.claude/plans/ledger.md` across the session: per agent run, tool calls, wall-clock, verification runs, review verdict (ORCHESTRA.md §4). `/orchestra-plan` writes work orders to `.claude/plans/<slug>.md`; `/orchestra-review` runs an on-demand review of arbitrary existing changes; `/orchestra-status` reports the harness's live state — mode, enforcement, company, packs, config, Sol lane availability, plans/ledger.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| "Orchestra: the Director does not use X" denial | Working as intended on Fable/Opus — delegate instead. On Sonnet/Haiku the guard stands down automatically; a denial there means model detection failed. |
| Guard denies a tool in a Sonnet/Haiku session | Model detection failed — this should never happen. Pause the harness (`.claude/orchestra.pause`) and file a bug against the master. |
| Hook seems inactive | Approve project hooks at first launch (`/hooks` in Claude Code); confirm `.claude/settings.json` has the `orchestra-guard` entry. |
| Executor denied on `git commit` | Re-run the installer — it merges the git grants into `permissions.allow`. Check they survived a hand-edit of settings. |
| Executor denied on `git push` | Push is opt-in: `node install.js <project> --grant-push`. |
| `reviewer-codex` / `executor-codex-heavy` / `executor-codex-principal` / `executor-codex-luna` / `/cross-compare-plan` don't exist | The `codex` pack isn't installed — `node install.js <project> --packs codex`. `/orchestra-status` reports which packs are present. |
| Sol lane reports `UNAVAILABLE` | This is an **alarm condition under §5**, not a silent expected fallback — the Director shows the `⚠ CROSS-FAMILY REVIEW UNAVAILABLE` line and falls back to `reviewer`. Run `node .claude/hooks/orchestra-review.js --doctor` to check the Codex install; common cause on Windows is a helper file one directory too deep. |
| Review times out exploring the tree | The change was committed but reviewed in a live (dirty) checkout. Name base/head SHAs in the review order so `--base-ref`/`--head-ref` land; check the verdict header for `checkout: live working tree`. |
| Install refuses with "3.0 cannot safely upgrade a 2.0 roster:new install" | See "Migrating from 2.x" below — uninstall from the `v2.5.0-final` checkout first. |

## Versioning

The master's version lives in `VERSION` at the repo root; the installer stamps it into every project's `.claude/ORCHESTRA.md` header. **Patch** for fixes and doc-only changes, **minor** for new capabilities, **major** for breaking changes to the protocol or the `orchestra.json` format. [`CHANGELOG.md`](CHANGELOG.md) records what each version changed and why.

## Migrating from 2.x

3.0 is **breaking** for any project installed with `roster: "new"` — the 2.0 ticketed control plane (bridge, router, class registry, verifier, quartermaster) no longer exists on the Claude side. A project on that roster must be uninstalled with the **`v2.5.0-final`** checkout before 3.0 touches it:

```bash
git checkout v2.5.0-final
node install.js "<project>" --uninstall
git checkout main
node install.js "<project>" --packs codex   # normal 3.0 install
```

The 3.0 installer refuses a `roster: "new"` target outright rather than attempting an in-place migration — its ticket store, gate hooks, and pinned manifest keys have no 3.0 owner. A plain **legacy** 2.x project (no `roster` key, or `roster: "legacy"`) upgrades in place with an ordinary re-run: the config preflight scrubs the small set of deprecated keys (`reviewEngine`, `codex.execModel`/`codex.execEffort`/`codex.execLightModel`, and the roster/ticket-era keys) and leaves everything else untouched. See `CHANGELOG.md`'s `3.0.0` entry for the full list of what was removed and why.

## Layout

```
Orchestra/
├── README.md, CHANGELOG.md, VERSION, ORCHESTRA.md
├── install.js / install.ps1 / install.sh   ← idempotent installer/uninstaller
├── agents/            ← the ten core Claude agents + specialists/
├── hooks/orchestra-guard.js  ← PreToolUse hook enforcing Director law
├── skills/             ← orchestra-status, orchestra-plan, orchestra-review
├── tests/               ← harness tests (master-only; never stamped into projects)
└── packs/
    ├── README.md        ← the pack contract
    └── codex/            ← the OpenAI/Codex surface (optional, --packs codex)
        ├── pack.json, README.md, FIELD-VALIDATION.md
        ├── agents/       ← reviewer-codex, executor-codex-heavy,
        │                    executor-codex-principal, executor-codex-luna,
        │                    architect-claude-xhigh/-max,
        │                    architect-codex, plan-synthesizer
        ├── hooks/        ← orchestra-engine-mcp.js (MCP transport) + the three runners
        └── skills/cross-compare-plan/
```

Everything above `packs/` is the core harness and always installs. This folder is the **master copy** — edit here and re-run the installer per project to change the installed system.

## License

[MIT](LICENSE) — use, modify, and distribute freely with attribution; no warranty.
