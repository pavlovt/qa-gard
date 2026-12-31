# Changelog

## Unreleased

**Changed**

- The website's `llms.txt` links to a Markdown copy of each docs page (`/docs/<page>.md`), `llms-full.txt` has them
  all in one file, and each docs page links to its copy and to `llms.txt`.

- The dashboard calls the server through [torioki](https://pavlovt.github.io/projects/torioki/). While runs
  go, a project's page and the break-testing page ask only for what changes, and no longer load everything
  again every two seconds. A request that fails in between shows on the page, which keeps what it had, and the message goes when one is
  answered again. A server that does not answer is said in the dashboard's words, on a page and on a button.

**Docs**

- The documentation on the website has the layout that the documentation of every project has: the navigation with a search (and advanced search) on the left, the theme button at the top right.
- The home page of the website has a search button in the header (also Ctrl+K), which searches the documentation.

## 0.21.0

**Added**

- `pnpm measure --limit <usd>`: what all the runs may spend together, as `pnpm suite` has it.
- The seeded-bug measurement of kvesto, in `docs/measurements/kvesto`: 0 false passes of 5, 0
  false fails of 25.

**Fixed**

- `pnpm measure` keeps what each failed check saw and the step a run stopped at, in the file of
  `--out`, and prints them for a false fail. Before, only the ids of the checks were left, and a
  run that ended at a step gave no reason at all.

## 0.20.5

**Changed**

- The sign-in is brace-auth 0.6.0 (from 0.5.0), vendored. Its table of API keys, which qa-gard
  does not use, is called `auth_api_keys`; a database that 0.20.4 started on gets the new name
  by itself at the next start.

## 0.20.4

**Changed**

- The sign-in is brace-auth 0.5.0 (from 0.3.0) and the server framework is Hino 0.29.0 (from
  0.28.0), both vendored. brace-auth now answers with promises, so the code that asks it does
  the same; nothing changes for whoever uses qa-gard. The database gets brace-auth's new
  tables and columns by itself at the next start, and open sessions stay open.
- A token of `pnpm mcp-token` gets an id and a start, as a session of the dashboard has.

## 0.20.3

**Fixed**

- A set of runs does not start on an app while a run, a hunt or an exploration of its own is
  still working there: the set would reset the data under it. It is refused, as a job of its
  own already was while a set runs.
- A new flow cannot take the id of a draft it does not come from. There were then two flows
  with one id, and the draft could never be accepted.
- The files of flows, drafts and break attempts, and the config of a flow group, are written
  whole or not at all: a server that ends in the middle leaves the file as it was.
- A set of runs whose end cannot be saved, or whose jobs cannot be read when it ends, still
  lets go of the app, and no longer fails the shutdown that waits for it.

## 0.20.2

The rest of what the second review found.

**Security**

- A finding of a hunt is run again as the role the hunt was logged in as. The model could name
  another role, so words of a page could have had an attempt saved that later ran as an admin.
- Service workers are not started in a run's browser: what one answers passes neither the
  rule about hosts nor the faults of a break attempt, nor is it what the app serves now.
- Who manages people with a lesser role cannot take back an invite, or a link for a new
  password, of someone who may do more than they.
- The MCP server leaves a name and a password in `QA_GARD_URL` out of what it says to the
  model, and shows no screenshot larger than 5 MB.

**Fixed**

- A login form inside a frame of the app's own pages can be logged in to: the password and
  the one-time code are typed there, and are read back as dots like anywhere else.
- A request that was waiting when a run's browser closed no longer leaves an unhandled error.
- The dashboard: a second press on Hunt, Write variants, Run, Pause, Resume or a rewording
  starts nothing twice; saving the account of one role keeps what is typed for the others;
  a sign-out that did not happen is said; new words for a step are not put back to the old
  ones while a job goes on; two review notes on one flow no longer break the project page;
  the role of a new invite starts at one its maker can give.

## 0.20.1

A second review of the whole code base: what it found, fixed.

**Security**

- **A redirect no longer takes a run out of the tested app.** The browser follows a redirect
  without asking again, so an allowed address that answered with one (an open redirect of the
  app, a hand-off to another site) put the tab on a page the model could read and use. A tab
  that lands outside the allowed hosts is now taken back to an empty page, and nothing is read
  or done there in the meantime.
- A password or a one-time code is not typed when the click before it failed in the same turn:
  it would have gone into whatever field had the focus, and a mailed code would have been spent.
- A scan reads fewer files that may hold secrets: `.yarnrc.yml`, `auth.json`, `*.ppk`,
  `.vault_pass`, the key files of cloud service accounts, and the folders `secrets`, `.secrets`
  and `.docker`.
- In the CI report, what a page said makes no link from a bare `www.` address, mentions nobody
  and refers to no issue; the name of a flow file that cannot be read stays inside its code.

**Fixed**

- `pnpm mcp-token <email>` without `--days` printed its usage and no token.
- `pnpm suite` ends with 2, not with the 1 of a failed check, when the runner itself broke
  down or the report could not be written; `pnpm measure` does the same for a config or a
  `measure.yml` it cannot read, and refuses a `--repeat` that is no whole number.
- A file that cannot be opened (held by the running app, or another account's) no longer ends
  a scan or a proposal: it is skipped in a search, and said to the model when it is read.
- Marking a flow as reviewed, or saving a draft for a goal, no longer writes over `review.yml`
  or `goals.yml` while the app model cannot be read.
- A hunt is told each server error and page error once, with how often, not thousands of lines.
- The spending of a project with many thousands of model calls is added up without copying
  the day's list for every call.
- The dashboard: a link of an invite is said to be used up only when the server says so, not
  when the server is down or busy; a tab shown again while a refresh is under way starts no
  second one beside it.
- MCP: `get_project` says when the test accounts could not be read, where it showed an empty
  list; an answer that is no JSON is said as a wrong `QA_GARD_URL`; the ids of a question and
  of a step are checked like the others.

## 0.20.0

A review of the whole code base (`docs/audit.md`): its bugs fixed, and what it found missing added.

**Changes that need your attention**

- **Roles.** `owner` is now `admin`. A `member` no longer adds a project by its folder and no
  longer saves or removes test accounts; a new `viewer` only reads. Roles of your own can be
  made on **Account**, each a set of permissions. See [Signing in](docs/guide/sign-in.md#roles).
- **The spending limit of a project holds for single jobs too**: a run, a scan, an
  exploration, a proposal, a hunt. It used to hold only for sets of runs.
- **A schedule on a git project itself is refused**: its flow groups have the schedules.
- **A link that sets a new password is good for one day**, not seven.

**New**

- **Audit log**: every change and sign-in, with who and from where, in `audit.log` of the data
  folder and on **Account** (`GET /api/audit`). `QA_GARD_TRUST_PROXY` for the addresses behind a proxy.
- **Sessions**: **Account** lists where you are signed in, tokens included, and ends one; who
  manages people signs someone out everywhere.
- **`browser` in `config.yml`**: `allowedHosts` (more hosts a run may open, also in explorations
  and hunts), `ignoreHTTPSErrors`, and `dialogs: accept`. Frames of the app's own pages are read
  and used like the rest of the page.
- **An authenticator can be given as its `otpauth://` link**, with its digits, period and algorithm.
- **`QA_GARD_KEEP_DAYS`** removes the events and screenshots of old jobs; what they cost stays counted.
- **`QA_GARD_START_LIMIT`**: no more than 60 starts a minute per person, by default.
- **MCP**: `pause_job`, `resume_job`, `update_group`, `get_spend`; every tool says whether it is
  destructive or idempotent; a call to a server that says nothing ends after a minute.
- **Dashboard**: an error page that says what the server said; controls someone may not use are
  not shown; the address of a notification stays when only its tick changes; the docs site lists
  its guides on a narrow screen.
- A CI workflow (`.github/workflows/ci.yml`), and the checksums of the vendored tarballs.

**Security**

- A scan no longer follows a link out of the repository, and the address of a git project,
  a base URL and a notification are checked as web addresses. A run opens only the exact host
  and port it was allowed.
- Security headers on every answer, a limit on the size of a request, no sign-in routes when
  sign-in is off, the data folder closed to other accounts of the machine.
- What a page says is kept inert in the CI report, and marked as a record wherever it is
  given to the model. More spellings of a secret are masked in logs and command output.
- The test inbox closes connections that say nothing and takes no more than it can hold.

**Fixed**

- A report the model sent together with an action that failed is not taken; an answer cut off
  at its length limit is not acted on; refusals of the Claude API are said as what they are.
- A CI suite that was stopped never passes, and an unknown option or an empty `--flows` ends
  with 2. A measurement that was cut short counts nothing.
- A stopped job is over only when its work is. Nothing starts for a project being deleted.
  A run of its own waits for a set that works on the same app.
- A start set for late in the evening is still made after midnight. A break attempt as a
  visitor logs in as nobody. A scan keeps the facts an exploration found.
- A one-time code is not typed twice. A session lost by a fault loses the page's storage too.
- Long prompts of Haiku 5.5 are priced at their own rate.
- An app model that cannot be read is no longer written over; project files are written whole.
- The dashboard no longer shows one project's panels on another's page, sends a form twice,
  or loses events of a job; the docs search survives guides with the same headings.
- Many smaller ones across the packages: see the commits since 0.19.2.

Vendored: hinojs 0.28.0 and brace-auth 0.3.0, unchanged.

## 0.19.2

- **Flow groups: a git project's page says what its groups spent**, in all and by day
  (`GET /api/projects/<id>/spend`). It used to say nothing, since the project runs nothing
  itself. What a deleted group spent stays in that total.
- **Flow groups: a group says what it takes on disk**, in the tables of groups and on its
  page: its checkout with what the setup installed, and its own folder, measured after every
  preparing (`disk` of a group, in bytes).

## 0.19.1

What trying flow groups on brace-cms found.

- **Flow groups: a branch the repository does not have is refused** when the group is made. It
  used to make a group that was never ready. The **Branch** field suggests the repository's
  branches (`GET /api/projects/<id>/branches`, for an owner).
- **Flow groups: a group whose last preparing failed says so** on its page, with a link to the
  log. It used to say only "not ready", or that it was not prepared yet.
- **Flow groups: the log of a preparing says when the setup command ended** and how long it took.
- **Fixed:** a tab that a click opens is waited for longer on a machine that was slow to click,
  so the answer to the click names the new tab there too.

## 0.19.0

- **A phone-sized screen.** A run can be made on a 390 px wide touch browser with a mobile
  user agent: the **Screen** choice beside **Run all**, `?device=phone`, `pnpm suite
  --devices desktop,phone`, and `device` over MCP. A flow's `devices: [desktop]` keeps it off
  the phone. On a phone every run also fails when the page scrolls sideways. See the guide
  `docs/guide/screens.md`.
- **Resetting the test data.** `reset` in `config.yml` names a command that runs before every
  run, with the app down or (`afterStart: true`) up. Refused outside a test environment.
- **Repeat a flow, and see whether it is stable.** **Run 3 times** runs one flow again with
  nothing changed (`repeat_flow` over MCP). A flow's last 10 runs are shown as squares, and a
  flow whose runs disagree is marked **Unstable**.
- **The scan writes a fuller first `config.yml`**: the address, the login page and roles, and
  the start and reset commands it found, those two commented out for a person to check.
- **Tabs and file uploads.** A step can open, switch and close tabs (up to four), and a tab the
  app opens is followed. A flow can upload files from `.qa-gard/files`, and nothing else.
- **Break attempts: `signed-out`** ends the session from outside, in the middle of a flow.
- **`login.keep: true`** logs in once for the runs of one set that share a role and a screen.
- **A schedule and a notification.** A project's suite can start by itself at a time of day on
  chosen days (it needs a spending limit), and an address can be told by POST when a set did
  not pass. See the guide `docs/guide/automation.md`.
- **Look for bugs in the whole app.** A hunt with no flow to start from, as a visitor or a
  role, above all where no flow goes. Each finding is saved as a draft whose checks fail until
  the bug is fixed (`hunt_app` over MCP, `POST /api/projects/<id>/hunt`).

## 0.18.0

- **Flow groups.** A project can be a git repository (`https`, `ssh` or `user@host:path`, with an
  optional description) that qa-gard clones itself. It holds flow groups: each tests a branch,
  not necessarily a different one, with flows of its own. All groups are in one table, where
  each is started, paused, stopped or deleted. See the guide `docs/guide/flow-groups.md`.
- **A group's run of the suite first updates its checkout** to the tip of the branch and runs
  the new `start.setup` of `config.yml`. **App environment** holds variables that are not in git.
- **Security:** preparing and starting a group runs the repository's code on the qa-gard
  machine, as its user, with no sandbox. Only an owner adds git projects and groups.
- **MCP:** `list_groups`; every tool that takes a project takes a group; `get_project` names the
  latest run of the suite.

## 0.17.0

- **A spending limit for a set of runs.** A project takes a limit in US dollars, set on its
  page by an owner (`PATCH /api/projects/<id>`). **Run all** and "run all break attempts" stop
  when they have spent that much: the run that is going ends as `stopped`, and no next one
  starts. Single runs, scans, explorations and drafts are not capped. A limit is refused for a
  model whose price is not known.
- **Pause, resume and stop a set**, in the dashboard, over MCP (`pause_suite`,
  `resume_suite`, `stop_suite`) and at `POST /api/projects/<id>/suites/<set>/<verb>`.
- **Sets are kept.** The last 50 of a project are stored, so a page opened later sees the
  latest one. One that the server ended during is shown as interrupted.
- **`pnpm suite --limit <usd>`** stops a CI run at that cost and lists the flows not run.
- **Fixed:** deleting a project stops its runs and other jobs first.

## 0.16.0

What a full test of qa-gard on brace-cms found, fixed (`docs/measurements/brace-cms/full-test`).

- **Security: the server answers only under a name it knows** (`localhost`, an IP address, the
  machine's name, `QA_GARD_HOST`, `QA_GARD_ORIGIN`), so a domain pointed at your machine
  cannot start runs. **Breaking:** if people open the dashboard by a name of your own, set
  `QA_GARD_ORIGIN`; a name that a proxy puts in the `Host` header goes in the new
  `QA_GARD_ALLOWED_HOSTS`.
- **Messages that vanish.** What the page announces during the steps (alerts, statuses, live
  regions, toasts) is recorded and given to the checks.
- **Flows that test what they say.** A flow a model writes must name a check for each claim
  of its goal, and proposals include input that tends to go wrong.
- **One set of runs at a time** works on an app. Stopping a run now ends the break attempts
  after it, as it ends the suite. Over MCP, `run_breaks` reports the whole set.
- **Spend.** The project page shows what the calls to a model cost, in all and by day,
  drafting included (`GET /api/projects/<id>/spend`).
- **Browser actions** are in the job's record.
- **Fixed:** a project is added by its full path only; a flow file that cannot be read is
  named with what is wrong, and no longer stops `pnpm suite` from running the others; break
  attempts are not written outside a test environment; the writer of attempts is told what
  the browser cannot do; an outdated message on a new project; the dashboard on a phone.

## 0.15.0

- **`pnpm measure` logs in.** Its runs now go the way the runs of `pnpm suite` do: a flow
  whose role logs in starts logged in with the test account from the environment, the test
  inbox listens when the config has one, and the app is waited for at `start.readyUrl`. A
  missing account stops the measurement before the first run, and with `--out` the results
  are written after every run.
- **Fixed:** `pnpm measure` gave the app under test the `ANTHROPIC_*` and `QA_GARD_*`
  variables, the API key among them. It no longer does.
- The seeded-bug measurement on a real app, brace-cms, is in `docs/measurements/brace-cms`.

## 0.14.0

- **Run all.** The project page has a **Run all** button: every flow of the suite, one after
  the other, with the progress on the page. Each flow in the list now shows how its last run
  ended, with a link to it.

## 0.13.0

- **The whole suite through MCP.** `run_suite` runs every flow of a project, or the ones
  named, one after the other, and reports each: its verdict, the checks that failed with
  what was seen, and the step a run could not do. `wait_for_suite` goes on waiting for it.
  A flow whose test account is missing is skipped with the reason, and stopping one of its
  runs ends the suite. Behind it the API has `POST /api/projects/<id>/suites` and
  `GET /api/projects/<id>/suites/<suite>`.

## 0.12.0

- **An MCP server.** `pnpm mcp` lets a model that edits code, such as Claude Code or Claude
  Desktop, drive a running qa-gard server: add a repository, scan it, draft, try and accept
  flows, run them, read each failed check with its evidence and screenshot, and run break
  attempts. qa-gard finds and reports, and the model fixes the app. Confirming a guess,
  changing a flow of the suite and test accounts stay with a person. `pnpm mcp-token <email>`
  prints the token it signs in with. See [Driving qa-gard from a model](docs/guide/mcp.md).

## 0.11.0

- **One process.** The server also serves the built dashboard, on the same port as `/api`.
  `pnpm start` builds it and starts the server, and prints the address to open.
  `QA_GARD_DASHBOARD` points at another build, or `off` serves only the API.
- **Starting the app.** With `start` in `config.yml`, a job that opens the tested app in a
  browser, and `pnpm suite`, run `start.command` when nothing answers at `readyUrl` (by
  default `baseUrl`), wait for it, and end it with everything it started afterwards. Jobs at
  the same time share it. The command does not get the `ANTHROPIC_*` and `QA_GARD_*` variables.
  A config that already has `start` was only recorded until now, and is run from this version.
  A repository's config can now make the qa-gard machine run a command: see
  [Security](docs/guide/security.md).
- **Exploring logged in.** After the visitor's walk, an exploration walks the app once more
  for every role with a test account, logged in, and records what that role sees and flows
  that run as it. Only against a test environment, and each walk has its own budget, so an
  exploration costs more with every role. Free exploration around a flow with such a role is
  now logged in too, and is refused when the account is missing. The password and the TOTP
  secret are now also taken out of the page's title and address, in runs as well.
- **Test inbox.** With `login.inbox.port` in `config.yml`, qa-gard is the mail server of the
  tested app, on that port of this machine, and logs in with the one-time code or the
  sign-in link the app sends by e-mail. The model never reads the mail. A test account may then
  have no password, and has an e-mail address when its user name is not one
  (`QA_GARD_ACCOUNT_<ROLE>_EMAIL`). See [Logging in](docs/guide/login.md#codes-and-links-by-e-mail).

## 0.10.0

- **Signing in.** The server asks who you are. The first person to open the dashboard
  creates the owner account; an owner invites others with a link, as owner or member, makes
  links for a new password and removes people. Two-factor login with an authenticator app
  and backup codes. The session is an `HttpOnly`, `SameSite=Strict` cookie, and a request
  that changes something is refused when another site started it. `pnpm reset-password`
  is for an owner who is locked out. Built on brace-auth 0.3.0 with Hino's brace-auth
  plugin (Hino 0.28.0). New guide: [Signing in](docs/guide/sign-in.md).
- **Breaking:** an existing dashboard now opens on the page that creates the owner
  account. Set `QA_GARD_AUTH=off` to keep working without a login on your own machine.
- New settings: `QA_GARD_AUTH`, `QA_GARD_HOST` (listen on another address, only with
  sign-in on) and `QA_GARD_ORIGIN`.

## 0.9.0

- **Bulgarian is removed** from the dashboard and the site, and with it the site's `/bg/`
  pages. Multi-language work is on hold (see `PLAN.md`). The language switch stays in both
  headers and lists English only until the next language is added.

## 0.8.0

- **Logging in.** `login` in `config.yml` names the roles that log in. A flow with one of
  those roles starts logged in with that role's test account, with a one-time code when
  the account has a TOTP secret. The password and the code are typed into the page for the
  model and never given to it.
- **Test accounts.** A form per role on the project's page. Accounts are kept in the
  server's data folder, outside every repository, and are never sent back; or they come
  from `QA_GARD_ACCOUNT_<ROLE>_USERNAME`, `_PASSWORD` and `_TOTP` in the environment.
- **`pnpm suite`.** Runs a project's flows without the dashboard, for CI: exit code 0, 1
  or 2, a Markdown report, `--flows`, `--breaks`, `--base-url`, `--out`. The guide has a
  GitHub Actions workflow that posts the report on a pull request.
- **A second example.** `examples/login` is a tiny app with a password and a one-time
  code, to try logging in on.

## 0.7.0

- **Break testing.** A flow's *Break testing* page has the model write break attempts:
  variants of the flow that try what the app should not allow, from a fixed list of 19
  strategies (input, sequence, state, role, environment). They are saved to
  `.qa-gard/flows/<id>.breaks.yml`, pruned by you, and run as written. An attempt passes
  when the app held up.
- **Coverage.** A table of strategy by step says for each cell whether the app held,
  broke, has an attempt with no verdict, does not apply, or has nothing written.
- **Free exploration.** On the same page, the model looks for bugs around the flow with no
  script, within a budget of 20, 40 or 80 turns. Each finding is saved as a break attempt
  with what was seen, and is a claim until it is run.
- **`never` rules.** A flow can say what must never be true at the end. They are judged in
  every run of the flow and of every break attempt on it.
- **Generic checks.** Every run now also fails on a server error (5xx), an uncaught error
  in the page, a blank page, or something left loading. Existing flows are judged by them
  too, so a run that passed before can fail now.
- **Refused steps and faults.** A step marked `mayRefuse` that the app refuses ends the
  steps without failing the run. A break attempt can slow the network, fail requests or go
  offline from a given step.
- **`environment` in `config.yml`.** Break attempts are refused unless the app is on this
  machine or the config says `environment: test`.

## 0.6.0

- **The flow editor.** *New flow*, and *Edit* on a flow, open an editor for the goal, the
  steps and the checks. *Draft with the model* writes the steps and checks from a goal.
- **Drafts.** A flow that is not in the suite yet lives in `.qa-gard/drafts`: tried,
  edited, then added to the suite or rejected. A rejected draft is remembered with its
  reason and not proposed again.
- **Try it.** A try of a draft waits when a step cannot be done, with the browser as it
  is, for the step to be reworded.
- **Proposed flows.** *Propose flows* lists the goals of the app's users and drafts flows
  for the most important ones that no flow covers. *Propose from what changed* looks at
  the code changed since the last scan and marks the flows it may have affected.
- **Guesses.** A check a model wrote from the implementation alone is marked as a guess,
  and the flow cannot join the suite until it is confirmed or reworded.
- A job keeps a copy of the flow it ran, so its page stays readable after the flow changes.
- Changed: flows proposed by an exploration are drafts now, in `.qa-gard/drafts` instead
  of `.qa-gard/proposed`. Move the files of that folder if you have any.
- New guide: [Writing flows in the dashboard](docs/guide/authoring.md).

## 0.5.0

- **The app model.** *Scan the repository* on a project's page starts a job in which a
  model reads the code and writes what a tester needs to know to
  `.qa-gard/knowledge/app.yml`, each fact with the file it came from. It never reads
  files that may hold secrets.
- **Questions.** What the scan could not find out is a list of questions on the project's
  page. An answer is kept in the repository and survives the next scan.
- **Exploring.** *Explore the running app* walks the app in a browser, corrects the facts
  and proposes flows, which you accept or reject.
- Runs are given the app model, so the model knows the app before it opens it.
- A scan or an exploration that ended well is shown as done.
- New guide: [The app model](docs/guide/app-model.md).

## 0.4.0

- **Measuring.** `pnpm measure <repository>` runs every flow against the app with no bug in
  it and with each seeded bug of `.qa-gard/measure.yml`, and reports false passes, false
  fails, time and cost. The sample app has five seeded bugs.
- **Cost.** A job shows what it cost so far, at the list price of each model.
- **Cheaper runs.** Model calls use the prompt cache.
- **The site** (`apps/site`): home, tour, the guides with search, this changelog,
  `llms.txt` and `sitemap.xml`, with a theme switch and a language switch.
- **Bulgarian** for the dashboard and the site.
- Fixed: a run could end with "Invalid signature in thinking block" when the model took
  more than two screenshots in one step.

## 0.3.0

- **Dark theme.** A theme switch in the dashboard: system, light or dark.
- **Message files.** Every sentence of the dashboard is in `messages/en.json`, ready for
  more languages.
- **Codes, not sentences.** Run endings, executor notes and the server's refusals are
  codes with parameters, and the dashboard says them in the reader's language. The
  `reason` of a status event is now a code, not a string.
- `language` in `.qa-gard/config.yml`: the language the model writes in.

## 0.2.0

- **Real runs.** Flows run in a real browser: Playwright drives Chromium, and Claude does
  each step and judges each check through its browser tool. The browser may only open
  pages of the tested app.
- A screenshot after every step and check, and the tokens each job used, in the dashboard.
- The sample is a small runnable app with two flows.
- The first guides, in `docs/guide`.

## 0.1.0

- The scaffold: flows as files in `.qa-gard`, jobs with events, pause, resume and stop, a
  Hino server and a SvelteKit dashboard, with a demo executor.
