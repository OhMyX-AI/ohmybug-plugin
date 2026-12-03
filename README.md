<img src="assets/logo.svg" alt="" width="96" height="96" align="left">

# OhMyBug plugin — bughunter

<br clear="left">

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/6d7g8J44C7)
[![#1 on ReviewBench](https://img.shields.io/badge/ReviewBench-%231-0F7B5F)](https://review-bench.ai)
[![Price: from $4](https://img.shields.io/badge/price-from%20%244-0F7B5F)](https://ohmybug.ai)
[![Listed on mcp.so](https://img.shields.io/badge/listed%20on-mcp.so-111111)](https://mcp.so/servers/ohmybug)

[![OhMyBug: a cloud bug hunt for your coding agent's changes](https://ohmybug.ai/og.png)](https://ohmybug.ai)

We find the bugs your Claude Code missed. A review is charged only when it
reports a medium or worse bug that your own Claude does not reject: confirmed
real, judged unclear, or left without a verdict past the review's deadline.
$4 per such review (however many bugs it holds), $12 for a deep hunt you
choose ($24 on a wide change), minor findings free, first review free.

- **Lite review** and **snap review**: the price `get_balance` lists, where the service runs them
- **Fast review** · $4 · finds 76.5% of known bugs on our [OMBench](https://ohmybug.ai/bench/) benchmark, where a typical fast review takes 1.9 min
- **Deep review** · $12 ($24 on a wide change) · finds 86.1% of known bugs on our [OMBench](https://ohmybug.ai/bench/) benchmark; it takes longer than a fast review

Pick a mode for one hunt with `/bughunter:review lite` (or `snap`, `fast`); without one, on a pushed commit the service may start with a first step (snap, or lite on accounts set to lite), and a fast review follows when that step finds no medium or worse bug ([how it works](https://ohmybug.ai/modes/#route)); uncommitted work, a payload hunt (diff + snapshot by upload) and a change the first step cannot take get the fast review. Lite and snap read the repository, so they need a pushed GitHub commit the service can read, and snap a diff under 1 MB. `/bughunter:stats` lists the modes the service runs for your key.

See the bug species our hunts keep finding in the [Bugarium](https://mcp.ohmybug.ai/bugs).

## Install (Claude Code)

```bash
claude plugin marketplace add OhMyX-AI/ohmybug-plugin
claude plugin install bughunter@ohmybug
```

That's the whole setup. On first use Claude Code opens a GitHub sign-in in
your browser; your account (with a free first review) is created
automatically. No keys to copy, nothing lands in config files.

In the first session after install, your assistant asks four quick questions
that set your defaults: which copy of your code goes to a hunt when OhMyBug
cannot read it on GitHub, the hunt that runs when you name none, whether
to keep stories of the bugs it finds, and whether findings only about
documentation block the merge. Run `/bughunter:setup` to change them
later, or use ohmybug.ai/me/policy. The questions need Claude Code's question
tool, so a headless run never sees them. The notice is offered at most 3
times per machine, on new sessions only, and the count is shared with Codex;
after that only `/bughunter:setup` asks. In Codex the questions start only on
your word: say "set up OhMyBug".

Headless or CI, with no browser: put an operator-issued `omb_` key (write to
[hi@ohmybug.ai](mailto:hi@ohmybug.ai) to get one) in `~/.ohmybug/api-key`,
and the plugin signs in with it. Claude Code does not pass variables named
like `*_KEY` to a plugin, so the key goes in this file, not in the
environment. From a CI secret:

```bash
(umask 077; mkdir -p ~/.ohmybug && printf '%s\n' "$OHMYBUG_API_KEY" > ~/.ohmybug/api-key && chmod 600 ~/.ohmybug/api-key)
```

Never type the key itself on a command line. A key in the file takes the place
of the browser sign-in; delete the file to go back to it. A revoked or wrong
key is refused and the browser sign-in stays off until you fix or delete the
file. A file that holds no
key is ignored with a one-line note. With the plugin installed, do not add a
second OhMyBug server for the key (see below).

## Install (pi)

[pi](https://pi.dev) has no built-in MCP — add the adapter, then the server:

```bash
pi install npm:pi-mcp-adapter
npx skills add OhMyX-AI/ohmybug-plugin --skill bughunter
```

The skill alone has no upload script (it ships with the full plugin), so pi
cannot hunt uncommitted work: push the branch and hunt the pushed commit.

Add to `.mcp.json` in your project root (or `~/.config/mcp/mcp.json`):

```json
{
  "mcpServers": {
    "ohmybug": { "url": "https://mcp.ohmybug.ai/mcp", "auth": "oauth" }
  }
}
```

Restart pi, run `/mcp-auth ohmybug` once — a GitHub page opens in the
browser, your account with a free first review is created
automatically. Then say "hunt bugs" or `/skill:bughunter`.

Prefer a raw key (CI)? Use `"auth": "bearer", "bearerTokenEnv":
"OHMYBUG_API_KEY"` instead of `"auth": "oauth"`.

Optional merge gate (pi has blocking tool hooks) — `.pi/extensions/ohmybug-gate.ts`:

```ts
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";

pi.on("tool_call", async (event) => {
  if (isToolCallEventType("bash", event) && /\bgh pr merge\b/.test(event.input.command)
      && !process.env.SKIP_BUGHUNT) {
    return { block: true, reason: "Final diff not hunted — run /skill:bughunter first (or SKIP_BUGHUNT=1)" };
  }
});
```

## Install (Codex app / CLI)

The plugin package wires the skill, MCP server, and Codex review routing in one
install. Codex uses the same GitHub OAuth flow as Claude Code:

```bash
codex plugin marketplace add OhMyX-AI/ohmybug-plugin
codex plugin add bughunter@ohmybug
codex mcp login ohmybug
codex update
```

The last line brings Codex itself up to date, and it stays last: where Codex
cannot tell how it was installed (for example, bundled inside another app) it
exits with an error, and by then the plugin, the MCP server and the sign-in are
already in place. Update that Codex the way it was installed.

After installation or an update that changes a hook definition, open
`/hooks`, review the OhMyBug hooks and trust the complete set if you want
routing, the merge gate, secret scanning and hunt recording. Then start a new Codex thread.
Codex skips non-managed plugin hooks until you trust their current definition.
Without that step the skill and MCP still install, but the automatic workflow
is not active. Ask Codex to run the OhMyBug cloud hunt (or use the plugin's starter prompt). A local
`APPROVE` from a code-review agent is not merge evidence.

Hook approval stays under your control because trusted hooks can execute commands.

### Existing skill-only installs

If the plugin was installed with `npx skills add`, keep the skill and add the
same MCP server explicitly:

```bash
npx skills add OhMyX-AI/ohmybug-plugin --skill bughunter
codex mcp add ohmybug --url https://mcp.ohmybug.ai/mcp
```

`codex mcp add` detects OAuth and opens the GitHub sign-in flow automatically.

A skill-only install has no upload script (it ships with the full plugin), so it cannot hunt uncommitted work: push the branch and hunt the pushed commit, or install the full plugin.

For headless CI, use an operator-issued raw `omb_` key — write to
[hi@ohmybug.ai](mailto:hi@ohmybug.ai) or DM [@ohmybug](https://x.com/ohmybug)
to get one:

```bash
export OHMYBUG_API_KEY=omb_...
codex mcp add ohmybug --url https://mcp.ohmybug.ai/mcp \
  --bearer-token-env-var OHMYBUG_API_KEY
```

(Claude Code without the plugin, for example in CI, can do the same with
`claude mcp add --transport http ohmybug https://mcp.ohmybug.ai/mcp
--header "Authorization: Bearer $OHMYBUG_API_KEY"`; an explicit
Authorization header disables the OAuth flow. With the plugin installed, use
the plugin's key file instead (see Install (Claude Code)). Where the plugin is installed,
any second server at the same URL can hide the plugin's own: one added this way,
or an `ohmybug` entry in the project's `.mcp.json` such as the pi setup above
writes. The OhMyBug tools then carry that server's name, `mcp__ohmybug__*`,
and the plugin's permission advice and the merge gate's permission check,
which name `mcp__plugin_bughunter_ohmybug__*`, do not apply to them.)

Questions → [Discord](https://discord.gg/6d7g8J44C7).

## First run: no pull request needed

Open your agent in the project and run `/bughunter:review` (or say "hunt
bugs in my code"). It hunts whatever is there: a branch against `main`,
uncommitted changes, the last commits, or – in a folder that is not a git
repository at all – the files themselves as new code. It says which one it
picked before anything is sent, and you can point it elsewhere ("hunt
`src/solver/`", "the last 3 commits").

On a GitHub repository, `/bughunter:scan` hunts the code this repository changed in the last 30 days
(`/bughunter:scan 14` for two weeks). The server reads the history from
GitHub and clones the repository on its side — nothing is uploaded from your
machine — then runs a deep hunt (it can run long) over the window's changed
code, and hands back one merged review that lists anything
it did not read. Your agent verifies the findings like any hunt. The start
answer's `billing` says which rule the scan is on: a free scan per repository per
period, or the deep hunt's price ($12, or $24 on a wide change) under the same
rule as any hunt. It needs the OhMyBug GitHub App on that repository, runs once per
repository per week, and is not a merge gate.

## What it does

- The hunt is the review: run it as soon as a change is ready, instead of a
  local review. Before every `gh pr merge`, a gate is the safety net: it checks
  the final diff was hunted (skip once with `SKIP_BUGHUNT=1`; review fixes
  change the diff and re-arm the gate).
- `/bughunter:review` (or just ask to "hunt bugs") hunts the pushed commit
  with no code uploaded (only the hunt's labels: the PR title and description, the briefing, the task), or sends the diff with a snapshot of the working
  copy; one line says what leaves the machine and what is left out.
- An orchestrated fleet of adversarial reviewers hunts on OhMyBug's models.
  Only findings that survive triage come back.
- Your own agent verifies each finding against your codebase and reports
  REAL / NOT_REAL / UNCLEAR. You see and approve the verdicts.
- Billing: one flat price per review with a medium or worse bug your agent does not reject — one or ten,
  same price: $4 fast (a lite or snap hunt: the price `get_balance` `modes` lists), $12 deep, $24 deep on a wide change (11+ folder chunks). Minor findings, review runs and false positives — $0,
  and so is a real medium you already deferred or accepted in your own ticket, once your agent marks it known
  (a hunt billed on CI, or one already billed at its deadline, stays charged). An unclear medium or worse is
  free at confirm but, like one nobody judged, is charged at the hunt's deadline.
- `/bughunter:stats` shows your record: bugs found, reviews run, balance.
- Before a diff or file contents leave your machine, a secret scan looks for
  credentials (vendor-prefixed tokens, private keys, key files) and names the
  file and line, with the value masked. A payload hunt sends the diff and a
  snapshot of the working copy (without ignored files, secret-named files such
  as `.env*`, `*.pem`, `.npmrc` or `.ssh/`, kubeconfig and `prod.env`-style
  files that are not source code, and submodules and other nested
  repositories, each named; the same names stay out of the diff and context
  files); the upload script
  scans both before anything is sent. A credential in the diff refuses the
  upload; a snapshot file that carries one is left out and named, and
  secret-named files are left out of the diff too. A payload it cannot read is
  refused too, and without `python3` nothing is uploaded. The same scan refuses
  a `submit_review` or `provide_files` that carries a credential; there,
  without `python3`, it cannot run and lets the call through unscanned (any
  submit, the text in its `meta` included, and a `provide_files` answer), saying so in a system
  message. A `challenge_finding` (a dispute, offered to some keys only) is
  held to tracked files of this repository and lines that exist in them, and
  every string it carries is scanned; without `python3` it is refused, and its
  path checks run even with the scan turned off. An `ask_ohmybug` question is scanned the same way; without `python3` it goes through unscanned, as a submit does, and it is kept in the account's talk thread on /me. A `refine_agreement` call (the entry, the note or the reason to drop a working-agreement candidate: a rule for one repository, drawn from a finding, that waits for the person's Yes on their account page) is scanned the same way, and without `python3` it goes through unscanned too. Every string in a submit's `meta` (the task, the PR title and
  description, the briefing) is scanned too, on a repo + ref submit as well. What the scan misses: it does not
  run on Windows, and a key the patterns miss,
  under a name off the list, is sent. The account's diff mode on
  `/me/policy` sends the diff without the snapshot. When a fast hunt's
  ticket asks for a partial copy, the snapshot holds only the changed files,
  the build manifests above them and the files that use the names the change
  calls or defines; the upload script builds that list from git and its
  manifest line says what went. A repository of more than 200,000 files or
  512 MB gets the changed files and their manifests only. Set
  `OHMYBUG_SECRET_SCAN=0` (in the `env` block of `settings.json`) to turn the
  scan off.
- The upload script's boundary: POSIX sh (tested under dash and bash on Linux and bash 3.2 on macOS),
  git >= 2.25, python3 >= 3.7, curl, gzip, on macOS or Linux. Anything else
  is unsupported: where the script can tell (python3 missing or older than
  3.7, git older than 2.25, no curl) it refuses with one sentence, and it never sends what it did
  not scan, unless the scan is turned off. The secret-name list is best
  effort. Stated, not handled: a hard kill leaves its private temporary folder behind, a full temporary folder sends
  nothing, and a working copy near the 1 GiB ceiling may not fit the agent's
  600 s shell call on a slow machine.

### What runs where

Everything that blocks or refuses lives in shell hooks, so it behaves the same
in every client. The Claude Code mod shows and offers; it never refuses. It
draws a button only where you have to decide (the deep-hunt offer, which spends
money); the agent's own watch picks up a finished hunt, so that band only says
what happened.

| | Claude Code 2.1.287+ | older Claude Code | Codex |
|---|---|---|---|
| Merge gate, secret scan, hunt records | yes | yes | yes |
| Hunt status in the status line, a toast when a hunt finishes or asks for files | yes | — | — |
| Band above the prompt when a tracked hunt finishes, fails or asks for files: the news only, no button; it goes once the agent reads the hunt or the next turn starts | yes | — | — |
| Deep-hunt offer (the `deep_offer` of a tracked hunt's `get_findings`) as **Run deep hunt** beside the offer's price — pressing it is your consent, sent to the server itself when the offer carries its button addresses (else asked of the agent) — **Not now**, which sends nothing, and **Not today**, which pauses the offer for 24 hours the same way | yes | — | — |
| A merge the gate refused: the gate's own words in the band, no button; it goes when the next turn starts | yes | — | — |
| Findings drawn as a card (`show the raw answer` keeps the original) | yes | — | — |
| `/hunts` pane | yes | — | — |
| A hunt read but not confirmed: one line in the system prompt and the same in the status line (`bughunt <id> · verdicts not sent`) until `confirm_findings` for that id; while another hunt runs or waits to be read, the status line shows that hunt instead | yes | — | — |

A finished hunt someone already read or judged — in another chat, or in a way
the mod did not see — gets no toast, band, resume or verdicts line here: the
mod asks the status URL (a finished, unread hunt again every few minutes), and
the server says whether the result was read or has verdicts. If the status URL
cannot be reached, the band stays until the agent reads the hunt or your next
turn starts.

Every chat on the machine sees the same list of hunts, and each hunt belongs to
one chat: that chat polls it, announces it and tells its agent about it. A chat
takes over a hunt another chat tracks when its agent reads that hunt to its
end, when its agent asks for it again (the server answers that it is already
running, or that the review was already escalated to it) and no other chat's
agent has read it yet, or when the deep offer's Run deep hunt is pressed for
it. Taken over, it is unread there until that chat's own agent reads it, so
no agent is asked for verdicts on findings it has not seen; verdicts already
sent stay sent. Every write reads the list again and changes only the one
hunt, so a chat does not put back an older copy of another chat's hunt. Two chats writing in the same few
milliseconds can still lose one write, and a chat still running an older
plugin version writes its whole list until it restarts.

The mod never starts a turn on its own unless you opt in. Two environment
variables tune it (in the `env` block of `settings.json`, or managed settings
for a team):

- `OHMYBUG_AUTO_RESUME=1` — when a tracked hunt finishes, fails or asks for
  files and the session is idle, send that hunt's next step instead of showing
  the band. Off by default.
- `OHMYBUG_STATUS=0` — keep the status line clear; the verdicts line in the
  prompt goes with it, so the agent is never told what the person cannot see.
  A deep hunt you start from the band's button is still told to the agent:
  the press is yours, and the agent did not start that hunt.

The VS Code extension has no band above the prompt; there the toast and the
status line carry it.
Turn the mod off with
`/plugin` like any built-in mod; the shell hooks stay.

## MCP contract (server: https://mcp.ohmybug.ai/mcp)

| Tool | In | Out |
|---|---|---|
| `submit_review` | `diff`, `files[{path, content}]`, `meta{language?, base_branch?, repo?, ref?, pr_title?, pr_body?, ticket?}` (`ticket`: the task the change implements, read as the author's stated intent), `upload?` (send the payload out of band), `mode?` (`lite`, `snap` or `fast`; absent: fast, or a routed first step that may go on to fast, see above) | `{review_id, status, mode, hunt_mode, pending_verdicts[]}`; with `upload: true`, also `upload_url`, `snapshot` and, on a fast hunt, maybe `pack: "partial"` (`required`: POST the repository snapshot to `<upload_url>/repo` first, then `{diff, files}` to `upload_url`; with `pack: "partial"` the upload script posts a partial copy to `<upload_url>/repo?pack=partial`; `off`: diff mode, the payload alone) |
| `get_findings` | `review_id` | `{status: running\|needs_files\|done\|failed, findings[{finding_id, severity, file, line?, title, failure_scenario, suggested_fix?, kind?, reported_severity?, second_read?}], groups[]? (a done answer with findings), low_groups?, review_report?, route_state?, deep_offer?{pitch, price? (the price sentence the pitch ends with), strength}, silent_bill?{at (null when unread), terms, billed?}}` |
| `provide_files` | `review_id`, `paths[]` (Claude Code: the plugin's hook reads them from disk) or `files[{path, content}]` | `{status, delivered}` |
| `challenge_finding` (some keys only) | `finding_id`, `claim`, `evidence[{path, line?, note?}]` (at most 5) | `{outcome: WITHDRAWN\|DOWNGRADED_LOW\|HELD\|null, message, check?}` |
| `confirm_findings` | `review_id`, `verdicts[{finding_id, verdict: REAL\|NOT_REAL\|UNCLEAR, reason, severity? (with REAL only), known?: {kind: deferred\|accepted, ref}}]` | `{confirmed, minor_confirmed, marked_known?, severity_ignored?, billed_usd, free_review_used, balance_usd, receipt_id}` |
| `refine_agreement` (only when an answer carries `agreements_waiting.refine`) | `proposal_id`, `note`, and `entry` or `drop{why}` | `{status: stored, proposal_id, message}`; refusals: `refused` (with `problems[]`), `not_found`, `key_kind`, `unavailable` |
| `get_balance` | — | `{balance_usd, free_reviews_left, confirmed_total, stats{…}, modes[{mode, price_usd, typical_s?, found_pct?}], deep_hunt?{price_usd, wide_price_usd, wide_min_chunks, typical_s, found_pct}, route?{first, then}}` |

Errors: `snapshot_required` (an inline diff outside diff mode, or a payload before its snapshot: nothing started or charged), `mode_unavailable`, `mode_needs_repo`, `mode_too_large`, `mode_with_deep` (the mode cannot run; nothing started or charged), `payment_required` (top up), `pending_verdicts` (resolve previous
review's verdicts first).
