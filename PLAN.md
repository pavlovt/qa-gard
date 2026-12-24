# qa-gard plan

qa-gard is a local tool that tests a web app by intent: a flow says in plain words what a
user is trying to do, a model drives a real browser to do it, and explicit checks decide
the verdict. Its main interest is not the happy path but the ways that intent can be
defeated (see [Break testing](#break-testing)).

It is first for my own repositories (brace-cms, then kvesto), to find out whether it is
useful at all, and later for customers' projects.

## Decisions

- **Name:** `qa-gard`, with a `.qa-gard` directory in each tested repository.
- **Shape:** a local single-user app, one server process, written so that it can be hosted
  later. One server handles several repositories, each registered by its path, or, for a
  git project, by its address: qa-gard clones it (`docs/guide/flow-groups.md`).
- **Server:** Hino (`D:\work\hino`) on Node. Run history in SQLite through `node:sqlite`.
- **Dashboard:** SvelteKit, BraceML, Tailwind v4 and shadcn-svelte. It is the control
  surface: everything is started, followed, paused, resumed and stopped from it, and results
  are read there. Paused runs are watched through screenshots, not taken over by hand.
- **Runner:** Playwright with Claude's browser tool, behind the `Executor` interface.
  No Midscene for now; it can be added later as a second executor to compare.
- **Layout:** pnpm monorepo: `apps/server`, `apps/dashboard`, `packages/core`.
- **Storage:** flows and app knowledge are files in the tested repository, with the
  dashboard as their editor. Screenshots and the run database live outside the repository.
  The exception is a flow group: its `.qa-gard` is in the data folder, so that updating its
  checkout can never overwrite it.
  Secrets (test passwords, TOTP secrets, the app environment of a git project) are never
  committed: the server's database or environment variables.

```
.qa-gard/
  config.yml        how to start the app, base URL, model settings
  knowledge/        the app model: routes, roles, data, each fact with its source
  questions.yml     open and answered questions
  flows/            one file per flow, plus its break variants
  drafts/           generated flows waiting for review, and the rejected ones
```

### Models

Each job has its own model setting.

| Job | Model |
|---|---|
| Repository scan, app model, question list | `claude-opus-5-6` |
| Choosing which flows to generate | `claude-opus-5-6` |
| Drafting a flow from a goal, typed or generated | `claude-sonnet-5-6` |
| Browser steps during a run | `claude-sonnet-5-6`, try `claude-haiku-5-5` once it can be measured |
| Checks and the final verdict | `claude-sonnet-5-6` |

## Jobs

A scan, an exploration and a run are all jobs: stages, a live event stream, and
stop/pause/resume. A pause takes effect between steps. Resume works only while the browser
is alive; after a server restart a run starts again from the beginning.

## Flows

A flow has a goal, preconditions (`role`, `needs`), steps in plain words, and explicit
checks. The verdict comes from the checks alone, never from how the steps seemed to go.

Authoring, in the dashboard:

1. Type the goal.
2. The model drafts steps and checks from the app model.
3. Edit the draft.
4. "Try it": the runner executes step by step, each step with its screenshot.
5. When a step goes wrong, pause, reword it, continue.
6. Save; the flow joins the regression suite.

## App model

Three passes, each a job:

1. **Scan the repository:** routes, roles, login method, forms, data entities, how to
   start the app, existing tests. Every fact records where it came from.
2. **Ask questions:** gaps become a question list in the dashboard; answers are stored as
   facts.
3. **Verify in the browser:** the agent walks the running app and corrects the model.

The verified model is what flows are generated from.

## Generated flows

A job proposes flows from the code, through the app model, so that a new project does not
start from an empty list. It is a second way into [authoring](#flows), not a replacement:
the model supplies the goals, and from there a draft is edited, tried and saved like a
typed one.

**The risk is the oracle.** Code shows what the app does, not what it should do. A check
copied from the implementation passes on the bug it should catch. So:

- **Goals, roles and steps may come from the code.** Steps are still plain words for a
  user, never selectors or routes, and the runner does not see the code.
- **Checks come from intent:** documentation, existing tests, texts on screen, validation
  messages, answered questions. Each check of a draft shows its source.
- **A check with only the implementation behind it is marked as a guess**, and has to be
  confirmed or reworded before the flow can be accepted. If the intent is unclear, it
  becomes a question in `questions.yml` instead.

The job:

1. **List goals** from the app model: what each role can achieve, not one flow per route
   or form. Goals that an existing flow or a rejected draft covers are dropped.
2. **Rank and cap.** By the damage if it breaks (money, access, data loss), then by how
   central it is. Ten drafts at a time by default: a list nobody reviews is worth nothing.
3. **Draft** goal, `role`, `needs`, steps and checks, with a reason for the proposal and the
   sources in the code.
4. **Try**, optionally, against the test environment. A draft that fails is either a wrong
   draft or a real bug. It is shown as failed with its evidence, and its checks are never
   reworded automatically to match what the app did.

Drafts live in `.qa-gard/drafts/`, outside the regression suite. Accepting one moves it to
`flows/`; rejecting one is remembered with its reason, so it is not proposed again.

**When the code changes**, the job can run on the difference since the last scanned commit:
it proposes flows for new behaviour and lists the accepted flows that may be affected. It
never edits an accepted flow by itself, because a flow that adapts to every change cannot
catch a regression.

The dashboard also shows the goals of the app model that no flow covers.

## Break testing

A flow is a claim to attack. Break attempts are derived from it systematically and judged
against rules that must never be violated. "The app" here means the tested app: this is
about the user's intent being defeated, not about flaky tests.

Break attempts are destructive: they run only against a test environment.

### 1. Invariants: something to violate

`checks` describe the happy ending. A break attempt needs a different oracle, so a flow
gets a `never` list:

```yaml
never:
  - id: no-unpaid-order
    expect: an order exists without a successful payment
  - id: no-negative-total
    expect: the cart total is below zero
```

Some oracles apply to every flow without being written: no 5xx response, no console
error, no blank page, no endless spinner.

### 2. Strategies: a finite matrix

Not every break can be listed, but strategies can, and each is applied to each step:

| Strategy | Examples |
|---|---|
| Input | empty, boundary, too long, wrong type, script-like text |
| Sequence | skip a step, double submit, go back, refresh, deep-link to a later step |
| State | violate a `needs` entry, stale data, changed in another tab, expired session |
| Role | run as a visitor or the wrong role |
| Environment | slow network, failed request, offline |

The dashboard shows coverage as strategy × step cells: held, broke, not applicable, not
tried.

### 3. Variants: generated once, kept as files

A job takes the flow and the strategy catalogue and has the model write concrete variants
to `.qa-gard/flows/<id>.breaks.yml`. They are reviewed and pruned in the dashboard, and
re-run deterministically as regressions instead of being reinvented on each run.

### 4. Running a variant

A variant is an ordinary flow: steps plus checks, where the checks are the `never` rules,
the generic oracles and the variant's own expectation ("the form refuses with a message").
A variant passes when the app held up. `runFlow` needs two changes:

- **Refused steps.** A step that cannot be done fails the run today. In a break attempt
  "the app refused" is often the correct outcome, so a step gets a third result besides
  done and could-not-do.
- **Fault injection.** `ExecutorContext` carries the faults of the environment strategies
  for the Playwright executor to apply.

### 5. Free exploration

An agent with a budget and the goal "reach any `never` state" looks for what the catalogue
misses. Every finding is frozen into a variant file, so it is reproducible.

A hunt of the whole app has no flow, so no variant file to write to. Its findings are
drafts: flows whose checks say what the app should have done, failing until the fix.

## Dark mode and languages

Both apply to the dashboard and to the site, which share one stack and so one solution.

### Dark mode

- Three choices: light, dark, and system (the default). The choice is kept in the browser
  and applied before the first paint, so a page never flashes the wrong theme.
- It is the `.dark` class of shadcn-svelte, switched by `mode-watcher`. Colours come only
  from the theme tokens: no fixed colour in a component, so a new screen is dark for free.
- Status colours (passed, failed, paused, held, broke) are checked for contrast in both
  themes, and never carry meaning alone: each has its word or icon.
- Screenshots of a run are shown as taken, on a neutral frame. The site's own screenshots
  are made by the script in both themes and shown in the reader's.

### Languages

**Frozen (2026-12-24).** Multi-language support will be built on a separate package that
does not exist yet, and the work continues when that package is ready. Until then:

- What step 2 built stays as it is: the English message files and the server's codes.
  New screens keep putting their sentences in the message files, so there is one place to
  move from, but nothing else is built on Paraglide.
- Not started before the package is ready: the second language, the language switch, the
  language in the site's URLs, translated guides, and `language` in `config.yml`.
- The rest of this section is the intended design, to be checked against the package
  when work resumes. Paraglide in particular may be replaced by it.

The second language is Spanish (`es`).

What is translated, and what is not:

| Text | Language |
|---|---|
| Dashboard and site interface, help entries | The reader's choice, English as the fallback |
| Guides | English first; a translated guide lives in `docs/guide/<lang>/`, and a missing one falls back to English with a note |
| What the model writes for people: drafted flows, questions, the reason for a verdict | `language` in `.qa-gard/config.yml`, per project |
| Flows, `never` rules, knowledge files | Whatever language they were written in; never translated |
| File formats, field names, ids, logs | English |

- **Messages:** Paraglide JS, one message file per language in each app. Help entries
  move from `help.ts` into these messages, keyed by term. A test fails when a language
  lacks a key that English has.
- **The server sends codes, not sentences.** A job status, an event and an error are a
  code with parameters, and the dashboard turns them into words. Without this the
  interface is translated and everything a job reports is not.
- **Choice:** the browser's language on the first visit, then a switch in the header,
  remembered. On the site the language is in the URL (`/es/docs/…`), with `hreflang`
  links and one `sitemap.xml` for all of them.
- **Formats:** dates, durations, numbers and costs go through `Intl`, never through string
  building. Plurals are message variants.
- A tested app can be in any language: steps and checks are plain words for the model,
  and the project's `language` tells it which language to expect on screen.

## Site and documentation

Same shape as brace-cms: the guides are markdown in the repository, and a static site
renders them.

### Three places, one source each

| Place | What it is for | Source |
|---|---|---|
| Help in the dashboard | What the thing on screen is, at the moment it is looked at | `apps/dashboard/src/lib/help.ts`: one entry per term, shown by `InfoTip` (later the dashboard's messages, see [Languages](#languages)) |
| Guides | How to do a task, and the file formats | `docs/guide/*.md` |
| Site | Why to use it, a tour, and the guides rendered | `apps/site` |

A help entry is one or two sentences and names its guide, so a tooltip can link to the
full explanation once the site exists. The same term has the same wording in all three.

Help in the dashboard, in the order the screens get built: flows (done), checks, the
verdict, each job status, the executor of a job, pause against stop, `needs` and `role`,
the app model and where a fact came from, questions, drafts and guessed checks, break strategies and the coverage
matrix, the `never` list.

### Guides

| Guide | Covers | Written with step |
|---|---|---|
| `getting-started.md` | Install, start, add a project, run the sample flow | 2 |
| `concepts.md` | Flow, step, check, verdict, job, executor: one paragraph each | 2 |
| `flows.md` | The flow file, field by field, with good and bad steps and checks | 2 |
| `configuration.md` | `.qa-gard/config.yml`, the server's environment, models per job | 2 |
| `dashboard.md` | Each screen; following, pausing, resuming and stopping a job | 2 |
| `secrets.md` | Test accounts, TOTP, where they are kept and what is never committed | 2, then 8 |
| `cost.md` | What a run costs, per model, and how to make it cheaper | 3 |
| `measuring.md` | Seeded bugs, false passes and false fails, reading the numbers | 3 |
| `app-model.md` | Scan, questions, browser verification; the knowledge files | 4 |
| `authoring.md` | Writing a flow in the dashboard: draft, try, reword, save; reviewing generated drafts | 5 |
| `break-testing.md` | `never`, strategies, variants, the coverage matrix; test environments only | 6, 7 |
| `ci.md` | Running in CI and posting on a PR | 8 |
| `security.md` | Who can reach the server; the commands a repository has run; what the model sees; destructive runs | 2, kept current |
| `troubleshooting.md` | What each job error means and what to do | grows with every step |

Rules, so the guides stay true:

- A guide is part of the step that builds its feature: the step is not done without it.
- Every YAML example in a guide is parsed by the real schema in a test, as Hino checks the
  code blocks of its guides.
- Screenshots are made by a script against the sample project, not by hand.
- `docs/llms.txt` lists the guides for coding agents.

### Site

`apps/site`: SvelteKit with adapter-static and BraceML, the same stack as the dashboard,
rendering `docs/guide` with `marked`.

- **Home:** what it does in one sentence, one screenshot of a run, and the three things
  that make it different: checks decide the verdict, the app model is remembered, and
  flows are attacked (break testing).
- **Tour:** one real flow from goal to verdict, in screenshots.
- **Docs:** the guides, with a sidebar and search.
- **Changelog**, `llms.txt`, `sitemap.xml`.
- A theme switch in the header, as in the dashboard. The language switch waits: see
  [Languages](#languages).

It is built after step 3. Before that there is no real run to show, and no measured number
to put behind the word `useful`.

### Open

- Whether the repository is public, and its licence: the site is published to GitHub Pages
  only if it is.
- Who keeps the Spanish guides current, once languages are unfrozen.

## Measuring "useful"

A small set of seeded bugs in a tested repository, and per run: false passes, false
fails, cost, time. Confirmed bugs from the `qa-bug-hunt` folders of brace-cms and kvesto
are candidates to re-introduce. Model choices (Haiku for browser steps) are decided on
these numbers.

Generated flows are measured the same way: how many drafts are accepted, how much they are
edited first, what a batch costs, and how many seeded bugs they catch next to the
hand-written flows. The generator must not see the seeded bugs or the hand-written flows
of the project it is measured on.

## Order of work

1. Scaffold: jobs, events, pause/resume/stop, dashboard, demo executor.
2. Playwright executor with Claude's browser tool. Done: `packages/browser`, screenshots
   and token counts in the dashboard, the first guides in `docs/guide`, the theme switch,
   the message files and the server's codes.
3. Seeded-bug measurement. Then the site (see [Site and documentation](#site-and-documentation)).
   Done for the sample app: `pnpm measure`, `docs/measurements`, `apps/site`. (Bulgarian was added here and removed in 0.9.0; the
   language switch stays.)
   Done for brace-cms too: `docs/measurements/brace-cms`.
   Not done: the same measurement on kvesto, which needs its bugs behind
   switches and a way to log in.
4. App model: scan, questions, browser verification. Done: `packages/scan`, `exploreApp` in
   `packages/browser`, the project page, `docs/guide/app-model.md`. Not done: starting the
   app from `start` before exploring.
5. Flow authoring in the dashboard, then generated flows (see
   [Generated flows](#generated-flows)): authoring first, because drafts are reviewed in
   its editor. Proposals from a code difference come last in this step. Done: the editor,
   drafts, try with rewording, `draftFlow` and `proposeFlows` in `packages/scan`, goals,
   guesses, proposals from a difference, `docs/guide/authoring.md`.
6. Break testing 1–4: `never` invariants and generic oracles, refused steps, the strategy
   catalogue, variant generation, fault injection, the coverage matrix.
   Done: `never` rules, the generic oracles, refused steps and faults in the executor,
   `.qa-gard/flows/<id>.breaks.yml`, the coverage table and its page, `environment` in
   `config.yml`, guide `break-testing.md`.
7. Break testing 5: free exploration. Done: `huntFlow` in `packages/browser`, a budget of
   turns, findings saved as break attempts with what was seen.
8. TOTP login, a CI hook that posts results on a PR. Done: `login` in `config.yml`, test
   accounts kept by the server or read from the environment, TOTP codes, `pnpm suite`
   (`packages/ci`) with a Markdown report and a workflow that comments on a PR in
   `docs/guide/ci.md`.

Each step from 2 on includes its guides and its help entries in the dashboard.

Dark mode and the message files (see [Dark mode and languages](#dark-mode-and-languages))
come with step 2, before more screens exist: the screens of step 1 are moved over once,
and from then on no step adds a fixed colour or a sentence outside the messages. The
server's codes come with step 2 as well, since that is where real job errors start.

The second language, Spanish, is not tied to a step any more: it waits for the
multi-language package (see [Languages](#languages)), and the site is built in English
without it.

The `never` list and the refused-step result (part of 6) touch only `packages/core` and
can be done before the Playwright executor exists.

## Open before customer projects

- Which model provider sees their screenshots.
- Where their test credentials live.
