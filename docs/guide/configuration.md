# Configuration

## The project: `.qa-gard/config.yml`

```yaml config
# Where the tested app answers.
baseUrl: http://localhost:4400

# The model of each job. Leave this out for the defaults, which are shown here.
models:
  scan: claude-opus-5-6      # reads the repository: the scan and the proposals
  draft: claude-sonnet-5-6   # drafts a flow from a goal, in the editor
  steps: claude-sonnet-5-6   # drives the browser, in a run and when exploring
  checks: claude-sonnet-5-6  # judges the checks, which decide the verdict

# The language the model writes its notes and evidence in. English by default.
language: en

# Say `test` to allow break attempts against an app that is not on this machine.
# environment: test
```

| Field | Required | What it is |
|---|---|---|
| `baseUrl` | yes | The address of the app. A run starts there, and may only open pages on this host and port. |
| `models` | no | A Claude model per job. Any model that supports the browser tool works for `steps` and `checks`. |
| `language` | no | A language tag such as `en` or `es`. What the model writes for you is in this language. Flows are never translated, and the tested app can be in any language. |
| `environment` | no | `test` or `production`. Break attempts run only against a test environment. Left out, an app on this machine counts as one and anything else does not. See [Where break attempts may run](break-testing.md#where-break-attempts-may-run). |
| `login` | no | `url`, `roles` and `hint`: which roles start a run logged in. `keep: true`: a role logs in once in a [set of runs](login.md#keeping-a-login-for-a-set-of-runs). `inbox.port`: where qa-gard takes the mail of the app, for [codes and links by e-mail](login.md#codes-and-links-by-e-mail). The accounts are not in this file. See [Logging in](login.md). |
| `start` | no | `command` and `readyUrl`, for qa-gard to start the app itself. See [Starting the app](#starting-the-app). |
| `reset` | no | `command`, to put the app's test data back before every run. See [Resetting the test data](#resetting-the-test-data). |
| `browser` | no | What is particular about the browser of this project's runs. See [The browser](#the-browser). |

There are no secrets in this file: it is committed.

## The browser

```yaml
browser:
  # More hosts a run may open pages on, each as host or host:port.
  allowedHosts: [auth.example.test, pay.example.test:8443]
  # Open pages whose certificate is not trusted.
  ignoreHTTPSErrors: true
  # What is answered to a confirm(), prompt() or alert() of the page: dismiss (the default) or accept.
  dialogs: accept
```

- **`allowedHosts`**: a run opens pages only on the host and port of `baseUrl`. Name here
  the other hosts the app's own pages live on, such as its sign-in or a payment sandbox.
  Explorations and hunts keep to the same list.
- **`ignoreHTTPSErrors`**: for a test environment with a certificate of its own. Never for
  a real site: it switches off what tells the browser that it talks to the right server.
- **`dialogs`**: a run cannot see or press a dialog of the browser itself, so every one is
  answered at once and the model is told what it said. With `dismiss` a "Delete this?"
  is cancelled, so a step that deletes fails; with `accept` it goes through, and a prompt is
  answered with what it suggests. Choose `accept` only where a run saying OK to everything
  is safe, which a test environment should be.

The content of a frame is read and used like the rest of the page when the frame shows a
page of the app itself. A frame of another site (a card field of a payment provider) is
kept apart by the browser: the model is told it is there, and cannot read or fill it.

## Starting the app

```yaml
baseUrl: http://localhost:3000
start:
  command: npm run dev
  readyUrl: http://localhost:3000/health   # left out: baseUrl
  setup: npm install                       # only for a flow group of a git project
```

Every job that opens the app in a browser (a run, a try of a draft, a break attempt, a
hunt, an exploration) and `pnpm suite` first look whether `readyUrl` answers.

- It answers: the app is used as it is. Nothing is started, and nothing is ended.
- It does not: `command` runs through the shell (`cmd.exe` on Windows, `sh` elsewhere) with
  the repository as its folder, and qa-gard waits up to 60 seconds for an answer. Any HTTP
  response counts. When the job is done, the command and everything it started are ended.

Jobs of one project that run at the same time share one started app. It ends when the last of
them is done. A job of another project whose app has the same host and port stays queued
until then, so that it never runs against the wrong app. An app that qa-gard did not start
is used by every project that names its address.

The command has to keep running: one that ends before the app answers, also one that leaves
the app running in the background (`start /b`, `&`), ends the job as an error, with the last
lines it wrote. qa-gard then also ends what the command left behind, as far as it finds it.
Something started through several programs, such as a script of `npm run` that ends, may stay
and hold the port. The error says so when it can tell; end that process yourself, or the next
job takes it for an app you started.

The app gets the environment of qa-gard without the `ANTHROPIC_*` and `QA_GARD_*`
variables; from the server it also gets no `PORT`, which there is qa-gard's own.

`setup` prepares a checkout that qa-gard made itself, for a flow group of a git project, before
`command` can work there. It runs like `command`, in that checkout and with the same
environment, but has to end: it has 10 minutes, then it is stopped with everything it started.
It runs again when the commit, the line itself or the group's app environment changes. A
repository registered by its path is yours to prepare, and `pnpm suite` runs after your own
install, so both ignore `setup`.

A [flow group](flow-groups.md) differs in two ways: the variables of its project's **App
environment** are added for `setup` and `command`, and something else that already answers at
`readyUrl` is an error, not used as the app.

With `login.inbox`, the inbox listens before the command runs, so an app that looks for its
mail server when it starts finds it.

Nothing is started in demo mode, which opens no browser, or with `pnpm suite --base-url`.

This runs a command of the repository on the machine qa-gard runs on: see
[Security](security.md#a-repository-can-make-qa-gard-run-a-command).

The other files of `.qa-gard` are described where they are used: `flows/` in
[Flows](flows.md); `flows/<id>.breaks.yml` in [Break testing](break-testing.md); `knowledge/app.yml` and `questions.yml` in
[The app model](app-model.md); `drafts/`, `rejected.yml`, `review.yml` and `knowledge/goals.yml` in
[Writing flows in the dashboard](authoring.md); `measure.yml` in [Measuring](measuring.md).

## Resetting the test data

A run changes the app's data, and the next run meets what it left: an item that is on the
list already, a counter that is one higher. Then a flow passes or fails because of the run
before it, not because of the app. With `reset`, qa-gard puts the data back first:

```yaml
baseUrl: http://localhost:3000
start:
  command: npm run dev
reset:
  command: node scripts/reset-test-data.mjs
```

`command` runs through the shell with the repository as its folder, before every job that
opens the app in a browser (a run, a try of a draft, a break attempt, a hunt, an exploration)
and before every run of `pnpm suite`. It has to end, and to end with code 0. What it does is
yours: copy a database file into place, run the seed script, call the app. It is also where
the data a flow [`needs`](flows.md#fields) is made.

| Field | What it is |
|---|---|
| `command` | What to run. |
| `afterStart` | `true` when the command needs the app to answer, because it asks the app to reset itself. Left out, the command runs **before** qa-gard starts the app, as one that replaces a database file has to. |
| `timeout` | How long it may take, in seconds. 300 when left out. |

- **Before the app starts** means: qa-gard starts the app for each run anew, after the
  command. In the server that is how runs go anyway. `pnpm suite`, which otherwise starts the
  app once for all runs, then starts it for each. An app that runs already, one that qa-gard
  did not start, is not stopped: the command runs beside it.
- **When the command fails**, or does not end in time, the job ends as an error with the last
  lines the command wrote, and nothing is run: a verdict on data nobody knows the state of
  would mean nothing.
- **Only against a test environment.** The command wipes data, so a config with `reset` is
  refused where the app is not on this machine and the config does not say
  `environment: test`.
- Like `start.command`, it does not get the `ANTHROPIC_*` and `QA_GARD_*` variables. In a
  [flow group](flow-groups.md) it gets the app environment of the git project.

Every run logs in again after a reset, so a reset that empties the users must put the
[test accounts](login.md) back.

## The server: environment

Set these in the environment, or in `apps/server/.env` (see `.env.example` beside it).

| Variable | Default | What it is |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Your Claude API key. Without it the server is in demo mode. |
| `QA_GARD_EXECUTOR` | `auto` | `auto` uses Claude when there is a key. `claude` and `demo` force one. |
| `QA_GARD_HEADED` | `false` | `true` shows the browser window of each run. |
| `QA_GARD_DATA` | `.qa-gard-data` in your home folder | Where the run history and screenshots are kept, and the clones, checkouts and flows of [flow groups](flow-groups.md). |
| `QA_GARD_AUTH` | `on` | `on`: people sign in. `off`: no login, only on this machine. See [Signing in](sign-in.md). |
| `QA_GARD_DASHBOARD` | `apps/dashboard/build` | The folder of the built dashboard to serve, as a full path, or `off`. Without a build only the API is served; `pnpm start` builds one. `pnpm dev` leaves it to Vite. |
| `QA_GARD_HOST` | `127.0.0.1` | The address the server listens on. Another one needs `QA_GARD_AUTH=on`. |
| `QA_GARD_ORIGIN` | none | The address people open the dashboard at. Needed when that is a name of your own, or a proxy changes the `Host` header. |
| `QA_GARD_ALLOWED_HOSTS` | none | More names the server answers to, separated by commas and without ports: the one a proxy or another container puts in the `Host` header. |
| `QA_GARD_TRUST_PROXY` | `false` | `true` when the server is behind a proxy of yours: the audit log then takes a request's address from `X-Forwarded-For`. Left off, that header is ignored, as anyone can send it. |
| `QA_GARD_KEEP_DAYS` | none | How many days a job's events and screenshots are kept after it ended. Older ones are removed once an hour; what they cost stays counted. Unset: everything is kept. |
| `QA_GARD_START_LIMIT` | `60` | How many jobs, sets of runs and drafts one person may start in a minute. More is refused with 429. `0`: no bound. |
| `PORT` | `4310` | The server's port. The dashboard's development server expects this one. |
| `QA_GARD_DEMO_DELAY` | `1500` | How long the demo executor waits per step, in milliseconds. |
