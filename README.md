# qa-gard

An agentic QA tool. You describe a user journey through your app as a *flow* (a goal, steps
in plain words, and explicit checks), and qa-gard runs it in a real browser and reports
pass or fail with evidence. A dashboard starts, follows, pauses, resumes and stops every job.

> Status: a scaffold. Jobs, events, pause/resume/stop and the dashboard work end to end,
> but only with a **demo executor** that opens no browser. See [What is not built yet](#what-is-not-built-yet).

## Layout

| Path | What |
|---|---|
| `packages/core` | The flow and config formats (Zod), the `Executor` interface, and `runFlow`: the step loop with pause, resume and stop. No server or browser code. |
| `apps/server` | The API: [Hino](https://github.com/pavlovt/hino) controllers on Node, run history in SQLite through `node:sqlite`, job events as server-sent events. |
| `apps/dashboard` | The dashboard: SvelteKit (a single-page app), [BraceML](https://github.com/pavlovt/braceml) templates, Tailwind v4, shadcn-svelte. |
| `examples/sample` | A folder with a `.qa-gard` directory, to try the dashboard with. |
| `vendor` | Hino as a packed tarball, until it is on npm. |

## What lives where

In each tested repository, in a `.qa-gard` folder that you commit:

```
.qa-gard/
  config.yml        base URL, how to start the app, the model of each job
  flows/<id>.yml    one flow per file
  knowledge/        the app model (not built yet)
  questions.yml     what the scan could not find out (not built yet)
```

Outside the repositories, in the data folder (`QA_GARD_DATA`, by default `.qa-gard-data` in
your home folder): the run history. Secrets go in neither: they will come from the environment.

A run's verdict comes from its checks alone. A step that cannot be done fails the run
before any check; otherwise every check is evaluated, and the run passes only if all do.

## Running it

Needs Node 24 and pnpm.

```sh
pnpm install
pnpm --filter @qa-gard/server dev      # http://127.0.0.1:4310/api
pnpm --filter @qa-gard/dashboard dev   # http://localhost:4311
```

Open the dashboard, add `examples/sample` by its full path, and run its flow.
`apps/server/.env.example` lists the settings.

The server listens on this machine only. It has no login, so do not expose it.

## Checks

```sh
pnpm test    # core and server tests
pnpm check   # TypeScript everywhere; the dashboard through `braceml check`
pnpm lint
```

## What is not built yet

- The real executor: Playwright driven by Claude's browser tool. Until then every run uses
  the demo executor, whose checks are always reported as not passed.
- Scanning a repository into an app model, and the question list.
- Creating and editing flows in the dashboard.
- Screenshots, TOTP and a test inbox, the seeded-bug measurement, and a CI hook.
- Serving the built dashboard from the server, for one process and one port.
