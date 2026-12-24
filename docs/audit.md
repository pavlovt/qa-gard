# Comprehensive Project Audit: `qa-gard`

- **Date:** 2026-12-25
- **Baseline:** commit `ee8929b` (version `0.19.2`)

## Executive Summary & Baseline Health

`qa-gard` is a thoughtfully engineered monorepo with clean package boundaries, strong domain modeling (Zod schemas, explicit check-based verdicts, break testing, and a well-reasoned threat model in [security.md](./guide/security.md)), and an impressive suite of integration tests.

**Current automated check baseline:**
- `pnpm lint` (`biome lint .`): **Passed** (141 files checked; note `.svelte` files are excluded in [biome.json](../biome.json#L18)).
- `pnpm check` (`tsc` / `braceml check`): **Passed** with 0 errors (minor SvelteKit `tsconfig_extends_missing` warning in `apps/dashboard` and `apps/site`).
- `pnpm test`: **218/218 tests passed** across all 8 non-browser packages (`core`, `server`, `scan`, `mcp`, `ci`, `measure`, `dashboard`, `site`). `packages/browser` failed on 29 tests because Chromium isn't installed in this environment—notably, `driver.test.ts` and `environment.test.ts` gracefully skipped when Chromium was absent, while the remaining browser test files failed instead of skipping.

Below are the verified security issues, bugs, architectural bottlenecks, missing features, and test coverage gaps found across the codebase, prioritized by severity.

---

## 1. Security Issues

### Critical

1. **Symlink escape, case-insensitive folder bypass, and Windows NTFS ADS bypass in `Repository`**
   - **Where:** [repository.ts](../packages/scan/src/repository.ts#L28-L32), [repository.ts](../packages/scan/src/repository.ts#L52-L62), [repository.ts](../packages/scan/src/repository.ts#L91-L141) (`Repository.#inside`, `read`, `list`, `search`, `isSecret`)
   - **Impact:** Breaks the core guarantee in [security.md](./guide/security.md#L96-L101) that scans never read secret files or anything outside the repository.
   - **Mechanism:**
     - `#walk()` skips symlinks, but `#inside()` only uses `path.resolve()` without `realpathSync()` or `lstatSync()`. Calling `read()`, `list()`, or `search()` on a symlink inside the repo (e.g., `docs/note.txt -> /etc/passwd` or `src/x -> ../../.env`) follows the symlink outside the repo and bypasses `isSecret()`, `SKIPPED_DIRS`, and `BINARY`.
     - `SKIPPED_DIRS.has(part)` is case-sensitive: on Windows/macOS, `read(".GIT/config")` or `list("NODE_MODULES")` bypasses the block and can leak `.git/config` credentials.
     - `SECRET` and `BINARY` anchor at `$`: on Windows NTFS, `read(".env::$DATA")` or `read("server.key::$DATA")` bypasses both regexes while `readFileSync` reads the default data stream.
     - `SECRET` misses common secret files (`*.env`, `.envrc`, `.pypirc`, `.pgpass`, `.htpasswd`, `*.tfvars`, `terraform.tfstate`, `kubeconfig`, extensionless `credentials`, `secrets.{ini,properties,sh,ts,js}`).
   - **Fix:** Resolve `realpathSync(this.root)` once and `realpathSync(full)` inside `#inside()`, verifying containment plus `isSecret`/`SKIPPED_DIRS`/`BINARY` against both logical and real paths (lowercased on case-insensitive platforms), reject `:` and null bytes in paths on Windows, and expand `SECRET`.

2. **`file://` and arbitrary URL schemes accepted in `baseUrl` / `readyUrl` -> local file read via Chromium**
   - **Where:** [project.ts](../packages/core/src/project.ts#L43-L48), [scan.ts](../packages/scan/src/scan.ts#L12-L16), [config.ts](../packages/scan/src/config.ts#L21), [executor.ts](../packages/browser/src/executor.ts#L227), [explore.ts](../packages/browser/src/explore.ts#L224), [hunt.ts](../packages/browser/src/hunt.ts#L202)
   - **Mechanism:** `ProjectConfig.baseUrl`, `start.readyUrl`, and `ScanResult` use bare `z.url()` instead of `z.url({ protocol: /^https?$/ })` (which `Notify.url` already uses). Zod v4 accepts `file:///etc/passwd`. Worse, `firstConfig()` writes scan-derived `baseUrl` active/uncommented into `.qa-gard/config.yml`, and the browser runners call `browser.page.goto(baseUrl)` directly (Playwright's `context.route('**/*')` does not intercept `file://`), allowing Chromium to open local files and expose them to Claude.
   - **Fix:** Enforce `z.url({ protocol: /^https?$/ })` in `ProjectConfig` and `ScanResult`, and validate `http:`/`https:` before every `page.goto()` and `fetch()`.

3. **`member` role can bypass owner-only RBAC for OS command execution, filesystem probing, and credential exfiltration**
   - **Where:** [projects.controller.ts](../apps/server/src/projects.controller.ts#L103-L106), [projects.controller.ts](../apps/server/src/projects.controller.ts#L176-L183), [projects.controller.ts](../apps/server/src/projects.controller.ts#L264-L281), [jobs.service.ts](../apps/server/src/jobs.service.ts#L941-L942), [accounts.service.ts](../apps/server/src/accounts.service.ts#L46-L48)
   - **Mechanism:**
     - `POST /api/projects` lacks `@Roles('owner')`. Any `member` can register arbitrary host directories (including a git group's checkout `path`, which `GET /api/groups` exposes to all signed-in users) as a standalone path project, then run flows/scans on it—executing its `.qa-gard/config.yml` `start.command`/`reset.command` via `shell: true` and bypassing the owner-only `PUT /api/groups/:id/config` gate.
     - `AccountService.get()` falls back to process-global `QA_GARD_ACCOUNT_<ROLE>_*` environment variables across *all* projects. Registering a project whose `baseUrl` points to an attacker-controlled host with `login.roles: ['admin']` causes qa-gard to submit the server's global credentials there.
     - `DELETE /api/projects/:id` lets any `member` delete an owner's path project (and cascade-delete all its jobs/suites/accounts), and `PUT/DELETE /api/projects/:id/accounts/:role` let any `member` overwrite or wipe stored test accounts (inconsistent with `PUT /api/projects/:id/env` requiring `owner`).
   - **Fix:** Require `@Roles('owner')` on `POST /api/projects`, `DELETE /api/projects/:id`, and `PUT/DELETE /api/projects/:id/accounts/:role`; hide host `path`/`home` from non-owners in `GET /api/groups`; optionally restrict path projects to a configured root allowlist.

4. **Automatic shell execution of untrusted branch `start.setup` with `app_env` secrets on group creation**
   - **Where:** [groups.controller.ts](../apps/server/src/groups.controller.ts#L34-L41), [groups.service.ts](../apps/server/src/groups.service.ts#L322-L359) (`GroupService.prepare`, `copyFirst`)
   - **Mechanism:** `GroupController.add()` immediately runs `startPrepare()` before an owner reviews the branch's `.qa-gard/config.yml`. `copyFirst()` copies `.qa-gard/config.yml` from the remote checkout (even when `branchFlows: false`), reads `config.start.setup`, loads the project's `app_env` secrets, and executes `setup` via `spawn(..., { shell: true })`. Anyone who can push a `.qa-gard/config.yml` to that branch gains immediate command execution + access to `app_env` as soon as a group is created.
   - **Fix:** Require explicit owner review/confirmation before executing `start.setup` / `start.command` / `reset.command` imported from a remote branch (e.g., copy `config.yml` as unapproved or require an explicit approve/save step before `prepare()` runs `setup`).

---

### High

5. **Browser SSRF: default-port host bypass and unrestricted iframes/subresources**
   - **Where:** [driver.ts](../packages/browser/src/driver.ts#L75-L81), [driver.ts](../packages/browser/src/driver.ts#L212-L220) (`isAllowedUrl`, `PlaywrightBrowser.create`)
   - **Mechanism:**
     - `isAllowedUrl` checks `hosts.includes(parsed.host) || hosts.includes(parsed.hostname)`. When `baseUrl` uses a default port (e.g., `http://localhost/` or `https://app.test/`), `new URL(baseUrl).host` omits the port (`localhost`), so `hosts.includes(parsed.hostname)` permits navigation to **every port** on that host (including qa-gard's own API on `4310`, SMTP inbox, local DBs) and across both `http:` and `https:`.
     - `context.route('**/*')` only checks `request.isNavigationRequest() && topLevel(request)`. Iframes (`parentFrame() !== null`), `fetch()`, XHR, `<img>`, and `sendBeacon()` can freely reach cloud metadata (`169.254.169.254`), loopback services, or external servers to exfiltrate data.
   - **Fix:** Compare normalized origins (`protocol + hostname + explicit port`) in `isAllowedUrl`; block link-local/metadata/loopback destinations for non-matching subresources and iframes.

6. **Per-IP auth rate limiting and security audit logging are disabled**
   - **Where:** [auth.ts](../apps/server/src/auth.ts#L25-L42) (`makeAuth`)
   - **Mechanism:** `createAuth()` is called without `addressOf` or `onEvent`. In `brace-auth`, omitting `addressOf` makes `ip` always `null`, disabling per-IP rate limiting (`failuresFrom`). Attackers can perform unlimited password spraying across emails, brute-force unknown 2FA `ticket`s, or trigger unauthenticated `scrypt` CPU DoS on `POST /api/auth/login` with unique random emails. Omitting `onEvent` also produces zero auth audit logs.
   - **Fix:** Pass `addressOf` (reading socket remote address via `@hono/node-server/conninfo`, with proxy header opt-in only when configured) and wire `onEvent` to structured security logging.

7. **Unbounded request body sizes & unbounded `Flow` schema (memory/disk DoS)**
   - **Where:** [app.ts](../apps/server/src/app.ts#L15-L46), [projects.controller.ts](../apps/server/src/projects.controller.ts#L49-L50), [flow.ts](../packages/core/src/flow.ts#L42-L59)
   - **Mechanism:** `braceAuthPlugin` only limits `/api/auth/*` bodies to 100 KiB; `app.ts` sets no global `bodyLimit`. Every API route buffers arbitrarily large JSON payloads, and `Flow` has no `.max()` bounds on strings or arrays—allowing multi-megabyte YAML flows written to disk and synchronously parsed on every `GET /api/projects/:id` and `GET /api/groups`.
   - **Fix:** Configure a global `bodyLimit` (e.g., 256 KiB) in `app.ts` and add `.max()` limits on `Flow`, `Step`, `Check`, `Never`, and `Breaks` schemas.

8. **Secret leakage & redaction bypass vectors**
   - **Where:**
     - [app.ts](../packages/core/src/app.ts#L47-L55), [app.ts](../packages/core/src/app.ts#L426): `runCommand()` masks `env` secrets in `lastLines(run.output(), env)` on timeout/failure (L416, L423), but calls `lastLines(run.output())` **without `env`** on success (L426). Also `appEnv()` exposes all non-`ANTHROPIC_`/`QA_GARD_` host variables (`AWS_*`, `GITHUB_TOKEN`, `OPENAI_API_KEY`, etc.) to repo shell commands, and `!drop.includes(upper)` (L52) is case-sensitive on `drop` elements.
     - [login.ts](../packages/browser/src/login.ts#L132-L143), [login.ts](../packages/browser/src/login.ts#L192-L199): `type_secret` only checks `field === 'password'` for passwords; `totp` and `email_code` type into *any* focused `<input>` or `<textarea>` (e.g., a public comment/search box via prompt injection) and remain visible in unredacted screenshots.
     - [page-script.ts](../packages/browser/src/page-script.ts#L212-L232): `rememberFields`/`hideChangedFields` don't pierce Shadow DOM (while `snapshot()` does), so secrets typed into Shadow DOM inputs leak in `read_page`; `window.__qaGardHidden`/`__qaGardBefore` are writable globals in the page's main world.
     - [accounts.ts](../packages/core/src/accounts.ts#L104-L118): `takeOut()` misses lowercase percent-encoding (`%2f`), HTML entities, and Base64.
     - [db.ts](../apps/server/src/db.ts#L29-L37): Tested-app passwords, TOTP secrets, `app_env`, webhook URLs, and user `totp_secret` are stored in plaintext SQLite with default OS permissions (no `0o700` on `QA_GARD_DATA`, no `0o600` on `qa-gard.db` / `-wal` / `-shm`).
   - **Fix:** Pass `env` to `lastLines()` on success; normalize `drop` to uppercase; tighten `type_secret` target validation; pierce Shadow DOM in field-hiding and use a closed-over `WeakSet` instead of `window.__qaGardHidden`; enforce `0o700`/`0o600` permissions on POSIX and consider authenticated encryption at rest for DB secrets.

9. **SSRF via notification webhooks & git URLs, plus incomplete webhook URL redaction**
   - **Where:** [automation.service.ts](../apps/server/src/automation.service.ts#L186-L215), [git.ts](../apps/server/src/git.ts#L47-L59)
   - **Mechanism:** `AutomationService.notify()` fetches any `http(s)` URL without blocking loopback, RFC1918, or cloud metadata (`169.254.169.254`) IPs after DNS resolution. At line 209, `cause.replaceAll(notify.url, 'the address')` only redacts the exact raw string—if `undici` normalizes the URL in an error message, the secret webhook URL leaks into `projects.notify_last` (visible to all `member`s). `GitService.checkUrl()` similarly permits probing internal/metadata endpoints.
   - **Fix:** Validate resolved IPs against private/link-local/loopback ranges (with an explicit opt-in if internal webhooks are needed), and map fetch failures to fixed error codes instead of persisting raw `cause` text.

10. **Prompt injection vectors (webpage -> verdicts & repo -> persistent prompts)**
    - **Where:** [environment.ts](../packages/browser/src/environment.ts#L69-L71), [executor.ts](../packages/browser/src/executor.ts#L95-L104), [executor.ts](../packages/browser/src/executor.ts#L155-L163), [config.ts](../packages/scan/src/config.ts#L49), [prompt.ts](../packages/browser/src/prompt.ts#L27)
    - **Mechanism:**
      - Any script on the tested page can invoke the exposed `window.__qaGardAnnounced(...)` binding to forge announcements interpolated directly into `checkTask`, influencing `report_check` verdicts.
      - Model-authored step `note`s (containing untrusted page text) persist in `RunContext.done` into all subsequent step and check prompts.
      - `firstConfig()` writes repo-derived `login.hint` active/uncommented into `.qa-gard/config.yml`, and `app.yml` facts are injected into `testerSystem` without untrusted-data delimiters.
    - **Fix:** Wrap untrusted announcements, step notes, hints, and facts in explicit structural delimiters; avoid exposing a trivially forgeable global `window.__qaGardAnnounced` (or tag/cap announcements and prevent page code from calling the binding directly by capturing inside the init script closure and invoking via a randomized private token).

11. **Synchronous ReDoS and event-loop freeze in `Repository.search()`**
    - **Where:** [repository.ts](../packages/scan/src/repository.ts#L117-L141)
    - **Mechanism:** Compiles model-supplied `pattern` via `new RegExp(pattern, 'i')` and executes it synchronously via `readFileSync` across up to 5,000 files × 256 KiB (1.28 GiB) with no regex safety check, timeout, or `AbortSignal`. A catastrophic backtracking regex freezes the entire server process.
    - **Fix:** Validate/reject nested quantifiers or run regex matching in a worker thread with a strict timeout, or use literal/RE2 matching and check `AbortSignal` per file.

12. **Local SMTP inbox DoS & queue deadlock**
    - **Where:** [smtp.ts](../packages/core/src/smtp.ts#L44-L50), [smtp.ts](../packages/core/src/smtp.ts#L146-L152), [smtp.ts](../packages/core/src/smtp.ts#L172), [inbox.ts](../packages/core/src/inbox.ts#L26), [inbox.ts](../packages/core/src/inbox.ts#L151-L160)
    - **Mechanism:**
      - `hangUp()` only calls `socket.end()` (half-close), never `socket.destroy()`—even on idle timeout—allowing clients that withhold FIN to exhaust `maxConnections` (50) permanently.
      - 1-byte TCP drips reset the 60s idle timer forever (slowloris) and push millions of tiny `Buffer` objects into `text.parts` (V8 memory amplification).
      - `Mailbox.secrets` grows unboundedly, and `InboxPool.open()` has an abort race between `await before` and `signal.addEventListener('abort', close)` that can deadlock `entry.queues` for that address.
    - **Fix:** Call `socket.destroy()` after a short grace period in `hangUp()` and immediately on idle/total-session timeout; enforce a total connection lifetime cap; coalesce incoming chunks; check `signal.aborted` immediately after `await before`.

13. **PR comment / `GITHUB_STEP_SUMMARY` Markdown & HTML injection in CI reports**
    - **Where:** [report.ts](../packages/ci/src/report.ts#L68-L111), [main.ts](../packages/ci/src/main.ts#L116)
    - **Mechanism:** `check.evidence`, `result.stopped.note`, `result.reason`, and `result.title` (derived from tested web pages / LLM / stderr) are interpolated raw into Markdown emitted to `GITHUB_STEP_SUMMARY` and PR comments. Untrusted content can inject raw HTML (`<img>` tracking pixels, `<a>`), GitHub `@mentions`, or newlines that forge fake passing summary blocks. `cell()` only escapes `|`.
    - **Fix:** Escape HTML (`<`, `>`), neutralize Markdown syntax / newlines in table cells and list items, or wrap untrusted evidence/notes in dynamically sized fenced code blocks.

---

### Medium Security Issues

- **Auth, cookie, CSRF & header hardening gaps** ([auth.ts](../apps/server/src/auth.ts#L36-L46), [dashboard.ts](../apps/server/src/dashboard.ts#L28-L56), [people.service.ts](../apps/server/src/people.service.ts#L73-L81)):
  - `QA_GARD_ORIGIN` with a trailing slash (e.g., `https://qa.example.com/`) is passed raw to `cookieSession({ origins })` instead of `new URL(...).origin`, breaking CSRF `Origin` checks.
  - `cookieSession` omits an explicit `secure` option (relying on `X-Forwarded-Proto`).
  - When `QA_GARD_AUTH=off`, `/api/auth/*` routes stay active (allowing `/api/auth/setup` to write users while `/api/auth/me` returns `401`).
  - Password reset tokens reuse the 7-day invite TTL instead of a short expiry (e.g., 30–60 minutes).
  - Missing HTTP security headers (`Referrer-Policy: no-referrer`—important since invite/reset tokens are in `/invite/<token>` URLs—plus `X-Frame-Options: DENY` / CSP `frame-ancestors 'none'` and `X-Content-Type-Options: nosniff`).
- **Spending-limit bypass & config disclosure inconsistency** ([projects.controller.ts](../apps/server/src/projects.controller.ts#L119-L131), [jobs.service.ts](../apps/server/src/jobs.service.ts#L244-L496)):
  - `GET /api/groups/:id/config` is `@Roles('owner')`, yet `GET /api/projects/:id` returns the full parsed `files.config` (including shell commands) to any `member`.
  - `projects.set_limit` is enforced only on suite/set runs; single jobs (`startScan`, `startExplore`, `startHunt`, `startAppHunt`, `startPropose`, `startBreaks`, `startRun`, `draft`) ignore spending limits completely.
- **Unbounded `stdout` in `GitService.#spawn` & unsafe `git diff` config** ([git.ts](../apps/server/src/git.ts#L326-L328), [projects.service.ts](../apps/server/src/projects.service.ts#L250-L273)): `stderr` is capped at 8,000 chars, but `stdout` grows without bound (OOM risk on malicious `ls-remote`); `ProjectService.changes()` runs `git diff` without `--no-ext-diff --no-textconv`.
- **Unsanitized Markdown HTML & `href` attribute breakout in `apps/site`** ([guides.ts](../apps/site/src/lib/guides.ts#L69-L90)): `link()` interpolates `href` without escaping quotes (`"`), and `marked.parse()` output renders via `{@html}` without sanitization (build-time contributor PR risk).
- **Unencoded URL path parameters in Dashboard & MCP clients** ([api.ts](../apps/dashboard/src/lib/api.ts#L99-L224), [Evidence.svelte](../apps/dashboard/src/lib/components/Evidence.svelte#L6), [client.ts](../packages/mcp/src/client.ts#L120-L169)): Path segments like `role`, `token`, `flowId`, `file`, and `variant` are interpolated without `encodeURIComponent()`.
- **CLI packages load the server's `.env`** ([packages/ci/package.json](../packages/ci/package.json#L10), [packages/measure/package.json](../packages/measure/package.json#L7)): Loading `../../apps/server/.env` pulls server-only secrets into CLI processes that spawn repo commands.

---

## 2. Bugs & Reliability Issues

### High

1. **Batched tool-call failure bypass in `converse()`**
   - **Where:** [conversation.ts](../packages/browser/src/conversation.ts#L125-L160)
   - **Mechanism:** When Claude returns `[browser_tool, custom_tool]` in one turn (e.g., `[left_click(...), report_step({ ok: true })]`) and the browser tool fails (`failed = true`), line 128 only short-circuits subsequent `browser.toolsetName` calls—line 143 still runs `options.onTool(...)`, allowing `report_step(ok: true)` or `report_login(ok: true)` to falsely succeed despite the failed action.
   - **Fix:** Also short-circuit custom tool calls (or at least terminal reporting tools) with `is_error: true` when `failed` is true.

2. **5× Haiku cost underestimation & unbounded image conversation growth**
   - **Where:** [prices.ts](../packages/core/src/prices.ts#L14-L35), [conversation.ts](../packages/browser/src/conversation.ts#L88-L164)
   - **Mechanism:** `converse()` never evicts older screenshots or 20 KB `read_page` snapshots across 40–60 turn `exploreApp`/`hunt` runs, leading to context-length failures and >100K prompt tokens. Meanwhile, `costOf()` only implements the base Haiku price tier even though the comment at line 14 notes Haiku 5.5 costs 5× above 100K prompt tokens—meaning spending limits can be exceeded by up to 5×. Additionally, `prices` only matches 4 exact unversioned model names, breaking cost accounting for dated model snapshots.

3. **CI suite aborted via `SIGINT`/`SIGTERM` can exit `0` ("all passed")**
   - **Where:** [suite.ts](../packages/ci/src/suite.ts#L259-L260), [suite.ts](../packages/ci/src/suite.ts#L290), [report.ts](../packages/ci/src/report.ts#L47-L50)
   - **Mechanism:** Breaking out of the `for (const item of suite.items)` loop on `options.signal?.aborted` skips recording remaining unrun items as `stopped`. If 1 of 5 flows passed before `SIGTERM`, `exitCode(results)` returns `0` and `markdown()` reports `all passed (1 of 1 flows passed)`.
   - **Fix:** Record remaining unrun items as `status: 'stopped'` on abort and ensure an aborted suite never exits `0`.

4. **Docs search crashes at runtime (`each_key_duplicate`) on current guides**
   - **Where:** [guides.ts](../apps/site/src/lib/guides.ts#L95-L108), [apps/site/src/routes/docs/[[slug]]/+page.svelte](../apps/site/src/routes/docs/%5B%5Bslug%5D%5D/+page.svelte#L74)
   - **Mechanism:** `sections` splits `guide.source` on `/^(?=#{1,3} )/m` *before* stripping fenced code blocks. YAML/shell `# comment` lines inside code fences (e.g., 5 in `configuration.md`, 1 in `measuring.md`) generate multiple sections with `{ slug: 'configuration', id: '' }`. Searching common terms (like `"model"` or `"app"`) triggers Svelte's `each_key_duplicate` crash on `(section.slug + section.id)`. Duplicate headings on a page similarly collide in the TOC.
   - **Fix:** Parse sections via `marked.lexer()` (or strip fenced code blocks before splitting) and deduplicate heading/section IDs.

5. **Dashboard SSE reconnect crashes Job page (`each_key_duplicate`) and mutates `data.events`**
   - **Where:** [apps/dashboard/src/routes/jobs/[id]/+page.svelte](../apps/dashboard/src/routes/jobs/%5Bid%5D/+page.svelte#L22-L31), [api.ts](../apps/dashboard/src/lib/api.ts#L223-L231), [jobs.controller.ts](../apps/server/src/jobs.controller.ts#L35-L40)
   - **Mechanism:** `jobs.controller.ts` ignores `Last-Event-ID`, `follow()` keeps the initial `after` query param, and `+page.svelte` pushes every event into `events` (which aliases `data.events` directly) without deduplicating by `seq`. On any transient disconnect, `EventSource` reconnects, replays earlier events, and crashes `each events as event (event.seq)` with `each_key_duplicate`. `follow()` also lacks `onerror` handling and `try/catch` around `JSON.parse`.
   - **Fix:** Clone `[...data.events]`, track `lastSeq` and ignore `event.seq <= lastSeq`, support `Last-Event-ID` on the server, and guard `JSON.parse`/`onerror`.

6. **Stale SvelteKit component state across route navigations (can overwrite wrong project/flow)**
   - **Where:** [FlowEditor.svelte](../apps/dashboard/src/lib/components/FlowEditor.svelte#L74), [Automation.svelte](../apps/dashboard/src/lib/components/Automation.svelte#L15-L22), [Accounts.svelte](../apps/dashboard/src/lib/components/Accounts.svelte#L28-L34), [GitProject.svelte](../apps/dashboard/src/lib/components/GitProject.svelte#L17-L31), [GroupPanel.svelte](../apps/dashboard/src/lib/components/GroupPanel.svelte#L32-L35), [projects/[id]/+page.svelte](../apps/dashboard/src/routes/projects/%5Bid%5D/+page.svelte#L239-L552)
   - **Mechanism:** Navigating between `/projects/A` -> `/projects/B` or `/flows/f1` -> `/flows/f2` reuses Svelte component instances without `{#key ...}`. `Automation.svelte` keeps Project A's inputs while saving to Project B; `Accounts.svelte` never re-runs `onMount`; `FlowEditor.svelte` keeps `f1`'s state when navigating to `f2`; `GitProject.svelte` lacks stale-response cancellation when fetching branches.
   - **Fix:** Wrap project/flow-scoped components in `{#key data.project.id}` / `{#key data.flow.id}` and cancel stale async fetches in `$effect`.

7. **`PATCH /api/projects/:id` partially mutates DB before failing validation; git projects can be scheduled**
   - **Where:** [projects.controller.ts](../apps/server/src/projects.controller.ts#L136-L146), [automation.service.ts](../apps/server/src/automation.service.ts#L84-L92)
   - **Mechanism:** Sending `PATCH { limit: null, schedule: { at: "06:30" } }` on a project with no existing schedule passes line 138, commits `set_limit = NULL` on line 141, then throws `400 schedule_needs_limit` on line 143—permanently wiping the spending limit on a failed request. Also, `setSchedule()` accepts git projects (`project.url !== undefined`), causing `runSchedules()` to fail with `409 project_has_groups` and retry every 30s for an hour daily.
   - **Fix:** Validate all fields together up front inside a SQLite transaction, and reject scheduling on git parent projects.

8. **Unawaited agent tasks after stop, unhandled `live.done` rejections, and deletion/shutdown races**
   - **Where:** [jobs.service.ts](../apps/server/src/jobs.service.ts#L213-L221), [jobs.service.ts](../apps/server/src/jobs.service.ts#L365-L458), [jobs.service.ts](../apps/server/src/jobs.service.ts#L771-L774), [jobs.service.ts](../apps/server/src/jobs.service.ts#L868-L983), [jobs.service.ts](../apps/server/src/jobs.service.ts#L1342-L1345)
   - **Mechanism:**
     - Unlike `prepare()`, the 6 agent jobs (`startScan`, `startExplore`, `startPropose`, `startBreaks`, `startHunt`, `startAppHunt`) let `runTask` resolve immediately on stop while the inner promise continues—allowing late `save*()` calls to recreate files in a deleted group or emit events after `'stopped'`.
     - Standalone `live.done` promises lack `.catch()` handlers (risking Node.js crash on `UnhandledPromiseRejection` if `emit()` throws during shutdown/`SQLITE_BUSY`).
     - `ready()` skips checking `groups.removing` for path projects; `draft()` is untracked by `stopProject()` and can fail with FK violations on concurrent project deletion; `groups.measure()` is unawaited and can race `removeFiles()` on Windows (`EBUSY`/`EPERM`); deleting a project with a running suite fires a spurious `automation.notify()` webhook.

9. **Missing `PRAGMA busy_timeout` and non-atomic multi-statement SQLite mutations**
   - **Where:** [db.ts](../apps/server/src/db.ts#L69-L70), [token.ts](../apps/server/src/token.ts#L27-L29), [reset.ts](../apps/server/src/reset.ts#L22-L24), [jobs.service.ts](../apps/server/src/jobs.service.ts#L969-L979), [jobs.service.ts](../apps/server/src/jobs.service.ts#L1458-L1468)
   - **Mechanism:** Running `pnpm mcp-token` or `pnpm reset-password` while the server writes to `qa-gard.db` fails immediately with `SQLITE_BUSY`. Multi-statement writes (`remove()`, `record()`, `remember()`) lack `BEGIN IMMEDIATE ... COMMIT` transactions.

---

### Medium Bugs (Grouped by Subsystem)

**Core, Browser & Scan**
- **`role-visitor` break attempts run authenticated** ([breaks.ts](../packages/core/src/breaks.ts#L92), [breaks.ts](../packages/core/src/breaks.ts#L131-L143)): `variant.role ?? flow.role` inherits `flow.role` because `Variant.role` cannot represent "no role" (`null`/`""`), so `role-visitor` variants run logged in.
- **Contradictory tab/cookie instructions in break-attempt generator** ([packages/scan/src/breaks.ts](../packages/scan/src/breaks.ts#L51-L59)): Lines 51–52 say *"The browser has one tab... cannot clear cookies"*, directly contradicting lines 58–59 (*"the browser loses its cookies... The browser has tabs"*).
- **`mergeScan()` wipes `browser:` facts** ([model.ts](../packages/core/src/model.ts#L124-L136)): Re-scanning a repository discards everything previously learned by `exploreApp`.
- **`proposeFlows()` treats drafts as accepted flows** ([propose.ts](../packages/scan/src/propose.ts#L24-L25), [propose.ts](../packages/scan/src/propose.ts#L294-L331)): `accepted` is populated from `options.flows` even though callers pass drafts too.
- **TOTP retry sends the same rejected code & ignores `AbortSignal`** ([accounts.ts](../packages/core/src/accounts.ts#L169-L174), [login.ts](../packages/browser/src/login.ts#L17)): Retrying within the same 30s window produces the exact same code; waiting for window rollover doesn't honor `AbortSignal`.
- **Playwright driver & page-script bugs** ([driver.ts](../packages/browser/src/driver.ts#L138-L141), [driver.ts](../packages/browser/src/driver.ts#L413), [driver.ts](../packages/browser/src/driver.ts#L511-L547), [page-script.ts](../packages/browser/src/page-script.ts#L151-L238)):
  - `Boolean("false") === true` checks checkboxes when Claude passes string `"false"`.
  - No `try/finally` around `keyboard.down` / `mouse.click` / `keyboard.up` (stuck modifier keys on error).
  - `evaluateHandle()` `ElementHandle`s are never disposed; every non-popup click sleeps 300ms–2s; `uploadPolicy` doesn't verify `statSync(file).isFile()`.
  - `pageText()` crashes when `document.body` is `null`; `<div role="heading" aria-level="2">` produces `level=IV`; `<input type="file">` inside `display:none` parents is skipped; iframes are never traversed.
- **`Environment` & lifecycle bugs** ([environment.ts](../packages/browser/src/environment.ts#L75-L118), [launch.ts](../packages/browser/src/launch.ts#L15), [executor.ts](../packages/browser/src/executor.ts#L226), [run.ts](../packages/core/src/run.ts#L139-L166), [app.ts](../packages/core/src/app.ts#L409-L500)):
  - `slow` fault route handler lacks abort handling and `try/catch` around `route.fallback()` (unhandled rejection on close); `signed-out` fault only clears cookies, leaving `localStorage`/`sessionStorage` JWT sessions signed in.
  - `launch.ts` and `executor.ts` leak abort listeners on normal `close()`; `explore.ts` and `hunt.ts` omit `browser.close()`.
  - `runFlow` skips `executor.oracles()` when a step fails (hiding 5xx/crash root causes) and skips `pausable()` before `open()`.
  - `killTree()` fails for external `ChildProcess` objects (`lives.get(child) === undefined` makes `Promise.race` resolve immediately), affecting `GitService.#spawn` on Windows where orphaned `ssh.exe` can survive `git.exe`.
- **Missing `max_tokens` truncation & Anthropic API error classification** ([conversation.ts](../packages/browser/src/conversation.ts#L92-L122), [agent.ts](../packages/scan/src/agent.ts#L120-L150)): Neither loop checks `stop_reason === 'max_tokens'` or maps 429/529/401/400 context errors to structured `CodedError`s.
- **Schema/parser edge cases**: Duplicate step/check/fact/question/goal IDs aren't rejected in `explore.ts`, `hunt.ts`, `scan.ts`, `propose.ts`, or `parseBreaks`; `firstConfig()` writes unquoted URLs; `mail.ts` `readable()` rejects all-lowercase/all-uppercase random magic-link tokens; `automation.ts` `isDue()` misses schedules across midnight (`23:45` at `00:10`) and DST spring-forward (`02:00` -> `03:00`).

**Server**
- **Non-suite jobs bypass `this.busy` lock** ([jobs.service.ts](../apps/server/src/jobs.service.ts#L78-L82), [jobs.service.ts](../apps/server/src/jobs.service.ts#L244-L466)): Single runs/explore/hunt can run concurrently with an active suite against the same `baseUrl` (including executing `reset.command` mid-suite).
- **`startSet()` leaks `busy`/`sets` if `remember()` throws; `startVariants()` returns 201 for nonexistent flow** ([jobs.service.ts](../apps/server/src/jobs.service.ts#L502-L516), [jobs.service.ts](../apps/server/src/jobs.service.ts#L708-L713)).
- **Draft try (`startTry`) pause/resume & `reword()` corruption** ([jobs.service.ts](../apps/server/src/jobs.service.ts#L303-L333), [jobs.service.ts](../apps/server/src/jobs.service.ts#L1403-L1412)): Pausing while waiting on a step leaves `control.#paused = true` after `resume()`/`reword()`; `reword()` updates SQLite before `rewordDraft()` succeeds.
- **Spurious `event: end` on SSE abort/shutdown** ([jobs.controller.ts](../apps/server/src/jobs.controller.ts#L33-L40)): Always yields `end` even when aborted by server shutdown, preventing clients from reconnecting; also lacks SSE keepalives for reverse proxies.
- **Uncaught scheduler crash on corrupt JSON** ([jobs.service.ts](../apps/server/src/jobs.service.ts#L199-L211)): `automation.due(now)` runs outside `try/catch` inside `setInterval`.
- **`saveProposal()`/`saveExploration()` partial write on draft ID collision & corrupt `app.yml` data loss** ([projects.service.ts](../apps/server/src/projects.service.ts#L222-L238), [projects.service.ts](../apps/server/src/projects.service.ts#L306-L357)): A single `try/catch` in `files()` resets `facts`/`questions` to `[]` on parse error, which a subsequent scan then overwrites.
- **Stored account passwords cannot be cleared via API** ([projects.controller.ts](../apps/server/src/projects.controller.ts#L270), [accounts.service.ts](../apps/server/src/accounts.service.ts#L82)); **`GitService.#turns` leaks map keys** ([git.ts](../apps/server/src/git.ts#L81)) and `lsRemote`/`checkBranch` don't forward HTTP abort signals.
- **Case-sensitive duplicate path registration on Windows** ([projects.service.ts](../apps/server/src/projects.service.ts#L175)); **CLI `reset-password` creates owner resets labeled as `member`** ([reset.ts](../apps/server/src/reset.ts#L36)).

**Dashboard, Site, MCP, CI & Measure**
- **`FlowEditor` bypasses HTML5 validation & orphans drafts on partial failure** ([FlowEditor.svelte](../apps/dashboard/src/lib/components/FlowEditor.svelte#L128-L262)): `Button type=button` bypasses `required`/`pattern`; unchecking both Desktop and Phone silently runs *both*; `draftWithModel()` doesn't uniquify suggested IDs against `taken`.
- **Dashboard polling loops overlap, leak rejections, and poll hidden tabs** ([GroupTable.svelte](../apps/dashboard/src/lib/components/GroupTable.svelte#L36-L40), [projects/[id]/+page.svelte](../apps/dashboard/src/routes/projects/%5Bid%5D/+page.svelte#L106-L110), [breaks/+page.svelte](../apps/dashboard/src/routes/projects/%5Bid%5D/flows/%5BflowId%5D/breaks/+page.svelte#L38-L42)).
- **Other Dashboard bugs**: Unreachable 2FA ticket reset ([login/+page.svelte](../apps/dashboard/src/routes/login/+page.svelte#L41)); unhandled `navigator.clipboard` crash on non-HTTPS origins ([account/+page.svelte](../apps/dashboard/src/routes/account/+page.svelte#L80-L84)); no confirmation before deleting a user ([account/+page.svelte](../apps/dashboard/src/routes/account/+page.svelte#L174)); missing double-submit guards on expensive LLM job buttons; `screens === 'both'` silently runs only Desktop on single-flow Run/Repeat ([projects/[id]/+page.svelte](../apps/dashboard/src/routes/projects/%5Bid%5D/+page.svelte#L36-L84)); `checkEvents.find()` instead of `findLast()` ([jobs/[id]/+page.svelte](../apps/dashboard/src/routes/jobs/%5Bid%5D/+page.svelte#L70-L75)); `bytes()` throws `RangeError` for values in `(0, 1)` ([say.ts](../apps/dashboard/src/lib/say.ts#L37-L46)); 401 during hover-preload redirects the whole tab and drops the return URL ([api.ts](../apps/dashboard/src/lib/api.ts#L30-L33)).
- **Broken relative guide links on `/changelog/` & stale "Planned" homepage badges** ([guides.ts](../apps/site/src/lib/guides.ts#L81-L83), [apps/site/src/routes/+page.svelte](../apps/site/src/routes/+page.svelte#L9-L13)): `render()` rewrites `*.md` to `../<slug>/`, breaking on `/changelog/`; homepage still marks `why_model` and `why_break` as `built: false`.
- **MCP client & polling bugs** ([client.ts](../packages/mcp/src/client.ts#L69-L174), [tools.ts](../packages/mcp/src/tools.ts#L60-L128)): No HTTP timeout or `AbortSignal` forwarding; `follow()` polls for up to 600s if manually paused; N+1 sequential fetches in `followSuite`; unbounded screenshot buffering with hardcoded `image/jpeg`; `projectId()` relative `resolve(ref)` collides with `process.cwd()`; missing `SIGINT`/`SIGTERM` shutdown.
- **CI & Measure bugs**:
  - `KeptSessions` isn't cleared when `config.reset` wipes test data between runs ([suite.ts](../packages/ci/src/suite.ts#L256-L330)).
  - `packages/ci/src/main.ts` doesn't catch `parseArgs` errors (exits `1` instead of `2`), `--flows " , "` silently runs *all* flows, and `runItems` lacks `try/finally` around `runFlow` to always invoke `after()` and remove abort listeners.
  - `packages/measure/src/main.ts` omits `uploads: join(suite.root, layout.files)` when creating `ClaudeExecutor`, doesn't sanitize model names in output filenames, and persists aborted runs as bogus `no-verdict` results.
- **Fragile cross-package relative reads** ([packages/mcp/src/report.ts](../packages/mcp/src/report.ts#L15-L17), [packages/ci/src/report.ts](../packages/ci/src/report.ts#L24-L26)): Both read `../../../apps/dashboard/messages/en.json` directly from disk, breaking standalone packaging.

---

## 3. Performance, Architecture & Operational Improvements

1. **Artifact & SQLite retention / cleanup (High):** Screenshot folders (`<QA_GARD_DATA>/artifacts/<jobId>/*.jpg`) are **never deleted**—even when a project or flow group is deleted—and `jobs`, `job_events`, and `model_calls` grow without bound ([executors.ts](../apps/server/src/executors.ts#L83-L90), [jobs.service.ts](../apps/server/src/jobs.service.ts#L957-L983)). Add deletion on project/group removal plus configurable retention (by age or count).
2. **SQLite indexes & query efficiency (Medium):**
   - `JobService.spend()` ([jobs.service.ts](../apps/server/src/jobs.service.ts#L1097-L1123)) runs an unindexed `json_extract(e.data, '$.type') = 'usage'` full-table scan and copies day arrays in O(N²) time. Store a `cost`/`usage` summary column or index `job_events` usage rows and push in-place.
   - Add missing indexes in [db.ts](../apps/server/src/db.ts): `suites(project_id)`, `model_calls(project_id)`, `sessions(user_id)`, and unique partial index on `projects(url) WHERE url IS NOT NULL`.
   - `GET /api/projects/:id` calls `this.projects.files(project)` **3 times** synchronously per request; `GET /api/groups` runs N+1 DB queries plus parses every group's YAML files just to count flows.
   - Add pagination to `GET /api/projects`, `GET /api/groups`, `GET /api/jobs/:id` events, and `GET /api/projects/:id/history`.
3. **Atomic YAML writes:** Use temp-file + `renameSync` in [projects.service.ts](../apps/server/src/projects.service.ts#L62-L66) and [groups.service.ts](../apps/server/src/groups.service.ts#L285-L288) to prevent truncated files on crash.
4. **Build, CI & dependency hygiene:**
   - Add `.github/workflows/` CI checks for `pnpm lint`, `pnpm format:check`, `pnpm check`, `pnpm test`, and `pnpm build`.
   - Align `@types/node` (`^26.6.12`) with `"engines": { "node": ">=24" }` (`.node-version: 24`) so TypeScript catches Node 25/26-only API usage.
   - Align `tsx` versions across packages (`^4.23.16` vs `^4.20.0`), update `apps/dashboard/tsconfig.json` and `apps/site/tsconfig.json` to extend `$app/tsconfig`, and add a shared check helper in `packages/browser` so all browser tests skip consistently when Chromium isn't installed.
   - Move shared English message templates and `plain()` into `@qa-gard/core` instead of reading `apps/dashboard/messages/en.json` via relative paths.
   - Publish or document provenance for vendored tarballs (`vendor/brace-auth-0.3.0.tgz`, `vendor/hinojs-0.28.0.tgz`).

---

## 4. Missing Features & UX Gaps

- **Security & Operations:**
  - Session / MCP token management UI & API (currently `pnpm mcp-token` issues up to 365-day bearer tokens with no way to list or revoke individual tokens without resetting the user's password).
  - Spending limits enforced across **all** job types (scan, explore, hunt, propose, single run) and monthly/project budgets—not just suites.
  - API rate limiting on expensive LLM/git endpoints and structured audit logging for auth and owner-level changes.
  - Custom CA / `ignoreHTTPSErrors` support for self-signed local HTTPS test apps.
- **Testing Capabilities:**
  - `allowedHosts` option in `exploreApp`, `huntFlow`, and `huntApp` (currently only on `ClaudeExecutor`).
  - `window.confirm()` / `window.prompt()` acceptance control (currently unconditionally dismissed, making apps with native confirm dialogs untestable).
  - Iframe traversal in `page-script.ts` and `localStorage`/`sessionStorage` clearing in the `signed-out` fault.
  - `otpauth://` URI support and custom TOTP `digits`/`period`/`algorithm` in `Account`.
  - Conversation history compaction / screenshot eviction for long `exploreApp`/`hunt` runs.
  - Missing MCP tools: `pause_job`, `resume_job`, `update_group`, `get_spend`, plus MCP tool annotations (`destructiveHint`, `idempotentHint`).
- **Dashboard & Site UX:**
  - Add a dashboard `+error.svelte` boundary, mobile navigation/drawer for `apps/site` docs, keyboard support for clickable rows in `GroupTable.svelte`, and remove the hardcoded developer placeholder `D:\work\brace-cms` in [apps/dashboard/src/routes/+page.svelte](../apps/dashboard/src/routes/+page.svelte#L79).
  - Allow toggling `always` in `Automation.svelte` without re-entering an already-saved webhook URL, and give break-attempt `stuck` a distinct neutral/warning badge color instead of red `destructive`.

---

## 5. Test Coverage Gaps

- **Server (`apps/server/src/`):**
  - Zero test coverage: `token.ts`, `reset.ts`, `main.ts` (`QA_GARD_AUTH=off` non-local host refusal, `--dev` mode, graceful shutdown), and `env.ts`.
  - Missing route/edge-case tests: `DELETE /api/invites/:id`, 2FA endpoints (`/api/auth/two-factor/*`, `/api/auth/login/code`), `member` RBAC on `POST /api/projects`, `DELETE /api/projects/:id`, and `PUT/DELETE /api/projects/:id/accounts/:role`, `PATCH /api/projects/:id` partial-failure atomicity and scheduling a git project, `QA_GARD_ORIGIN` trailing slash, `pause` + `resume`/`reword` in `startTry`, `saveProposal`/`saveExploration` draft ID collisions, corrupt `.qa-gard` YAML recovery, and concurrent deletion during active `draft()` or path-project jobs.
- **Core, Browser & Scan (`packages/{core,browser,scan}/src/`):**
  - No dedicated unit tests for `automation.ts`, `flow.ts`, `model.ts`, `project.ts`, `job.ts`, `session.ts`, `abort.ts`, `message.ts`, `conversation.ts`, `page-script.ts`, `announced.ts`, `redact.ts`, `prompt.ts`, and `agent.ts`.
  - Missing security/edge-case tests: `Repository` symlink escape / case-insensitive `SKIPPED_DIRS` / NTFS `::$DATA` ADS / ReDoS; `file://` `baseUrl`, default-port `allowedHosts` bypass, iframe/subresource egress, checkbox `"false"`, stuck modifiers, `uploadPolicy` on directories; batched `[browser_fail, report_step(ok: true)]` and `max_tokens` truncation; SMTP slowloris/half-closed socket DoS and `InboxPool.open` abort race; `variantFlow` `role-visitor` on authenticated flows; `runCommand` secret masking on success and `killTree` on external `ChildProcess`; TOTP retry within the same 30s window and Shadow DOM input redaction.

---

## 6. Recommended Priority Order

1. **Immediate (Security blockers before any multi-user or untrusted-repo usage):**
   - Patch `Repository.#inside()` (realpath + case-insensitive `SKIPPED_DIRS` + Windows ADS) and `z.url({ protocol: /^https?$/ })` for `baseUrl`/`readyUrl`.
   - Lock down RBAC (`POST/DELETE /api/projects`, `PUT/DELETE /api/projects/:id/accounts/:role`) and gate remote branch `start.setup` behind explicit owner approval.
   - Tighten `isAllowedUrl()` to exact origin matching, enable `addressOf` + `onEvent` in `makeAuth()`, add global `bodyLimit`, and mask `env` on `runCommand()` success.
2. **Short-term (High-impact reliability & UX fixes):**
   - Fix `converse()` batched tool-call failure bypass, CI `SIGINT`/`SIGTERM` exit `0` bug, docs search `each_key_duplicate`, dashboard SSE reconnect `each_key_duplicate`, SvelteKit `{#key}` stale-state bugs, `PATCH /api/projects/:id` transaction/atomicity, `PRAGMA busy_timeout`, and `role-visitor` break variants.
   - Sanitize CI Markdown PR reports and fix `smtp.ts` `socket.destroy()` + `inbox.ts` abort race.
3. **Medium-term (Operations, cost accuracy & test hardening):**
   - Implement artifact/DB retention cleanup, SQLite indexes, `spend()` optimization, Haiku >100K tiered pricing + screenshot history compaction, token revocation UI, and GitHub Actions CI + security regression tests for the gaps listed above.
