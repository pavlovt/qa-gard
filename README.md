<img src="docs/images/banner.png" alt="qa-gard: agentic QA for web apps. Describe it, run it." width="100%">

# qa-gard

An agentic QA tool. You describe a user journey through your app as a *flow* (a goal, steps
in plain words, and explicit checks), and qa-gard runs it in a real browser and reports
pass or fail with evidence. A dashboard starts, follows, pauses, resumes and stops every job.

> Status: early. A scan reads your repository into an app model, flows are written or
> proposed in the dashboard, and they run in a real browser, driven by Claude, with
> screenshots. See [What is not built yet](#what-is-not-built-yet)
> and the [guides](docs/guide/README.md).

## Layout

| Path | What |
|---|---|
| `packages/core` | The flow and config formats (Zod), the `Executor` interface, and `runFlow`: the step loop with pause, resume and stop. No server or browser code; `@qa-gard/core/app` (Node only) starts the tested app, and `@qa-gard/core/inbox` (Node only) takes its mail. |
| `apps/server` | The API: [Hino](https://github.com/pavlovt/hino) controllers on Node, run history in SQLite through `node:sqlite`, job events as server-sent events. |
| `apps/dashboard` | The dashboard: SvelteKit (a single-page app), [BraceML](https://github.com/pavlovt/braceml) templates, Tailwind v4, shadcn-svelte. |
| `apps/site` | The site: home, tour, the guides of `docs/guide` with search, changelog. Static, in English, with a language switch for the languages to come. |
| `packages/browser` | The Playwright driver for Claude's browser tool, the executor that runs a flow with it, and the exploration of a running app. |
| `packages/scan` | The jobs that read a repository: the scan into an app model, drafting a flow, proposing flows. Read-only, and never a secret file. |
| `packages/measure` | `pnpm measure`: runs the flows against seeded bugs and counts false passes and false fails. |
| `packages/ci` | `pnpm suite`: runs the flows without the dashboard, for a pipeline. |
| `packages/mcp` | `pnpm mcp`: the MCP server, so that a model such as Claude Code drives a running qa-gard server: it adds a repository, writes and runs flows, and reads what failed. |
| `examples/sample` | A folder with a `.qa-gard` directory, to try the dashboard with. |
| `vendor` | Hino and brace-auth as packed tarballs, until they are on npm. Their checksums are in `vendor/README.md`. |

## What lives where

In each tested repository, in a `.qa-gard` folder that you commit:

```
.qa-gard/
  config.yml        base URL, how to start the app, the model of each job
  flows/<id>.yml    one flow per file
  drafts/<id>.yml   flows that are not in the suite yet
  knowledge/        the app model and the goals of the app's users
  questions.yml     what the scan could not find out
```

Outside the repositories, in the data folder (`QA_GARD_DATA`, by default `.qa-gard-data` in
your home folder): the run history. Secrets go in neither: they will come from the environment.

With `start` in `config.yml`, qa-gard starts the app when nothing answers there yet, and ends
it afterwards ([Starting the app](docs/guide/configuration.md#starting-the-app)).

A run's verdict comes from its checks alone. A step that cannot be done fails the run
before any check; otherwise every check is evaluated, and the run passes only if all do.

## Running it

Needs Node 24, pnpm, and a Claude API key in `ANTHROPIC_API_KEY` (in the environment or in
`apps/server/.env`). Without a key the server runs in demo mode: no browser, nothing checked.

```sh
pnpm install
pnpm start   # builds the dashboard, then serves it and /api on http://127.0.0.1:4310
```

To work on qa-gard itself, run the two with reload instead:

```sh
pnpm --filter @qa-gard/server dev      # http://127.0.0.1:4310/api
pnpm --filter @qa-gard/dashboard dev   # http://localhost:4311
```

Start the sample app with `node examples/sample/app.mjs`, open the dashboard, add
`examples/sample` by its full path, and run one of its flows. [Getting started](docs/guide/getting-started.md)
has the details.
`apps/server/.env.example` lists the settings.

The first time you open the dashboard it asks you to create the admin account. The server
listens on this machine only; [Signing in](docs/guide/sign-in.md) says how to invite people,
how to host it for a team, and how to turn sign-in off (`QA_GARD_AUTH=off`).

## Checks

```sh
pnpm test    # core, browser (opens a headless Chromium) and server tests
pnpm check   # TypeScript everywhere; the dashboard through `braceml check`
pnpm lint
pnpm measure examples/sample   # real runs against seeded bugs; needs the API key, costs about $0.50
pnpm suite examples/sample     # the flows without the dashboard, for CI; exit code 0, 1 or 2
pnpm mcp                       # the MCP server on stdin and stdout; a client starts it, see docs/guide/mcp.md
```

The dashboard's words live in `apps/dashboard/messages/en.json`, never in a component, and
its colours come from the theme tokens, so every screen works in the dark theme. The server
sends codes (`packages/core/src/message.ts`), and the dashboard says them.

```sh
pnpm --filter @qa-gard/dashboard messages   # compile the message files after changing them
```

## What is not built yet

- Logging in to a tested app with a code by SMS, a passkey or an outside sign-in provider.
- More than one run at a time, and screens other than one desktop and one phone size.
- A hunt or an exploration on the phone screen, and a spending limit for anything but a set
  of runs.
