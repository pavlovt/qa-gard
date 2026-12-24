# Getting started

qa-gard tests a web app the way a person would: you say what a user is trying to do, a
model does it in a real browser, and explicit checks decide whether it worked.

It runs on your machine: a server, and a dashboard in your browser.

## What you need

- Node 24 and pnpm.
- A Claude API key, in the `ANTHROPIC_API_KEY` environment variable or in
  `apps/server/.env`. Without one the server runs in demo mode: runs open no browser and
  check nothing.
- Chromium for Playwright. If a run fails with "Executable doesn't exist", install it:

```sh
pnpm --filter @qa-gard/browser exec playwright install chromium
```

## Start it

```sh
pnpm install
pnpm start   # builds the dashboard and starts the server, on http://127.0.0.1:4310
```

The last line it prints is the address to open. It is one process: the server answers the API
under `/api` and serves the dashboard on the same port. To work on qa-gard itself, run
`pnpm dev` instead, and open the dashboard at http://localhost:4311.

The dashboard first asks you to create the admin account ([Signing in](sign-in.md)). To
work without a login on your own machine, set `QA_GARD_AUTH=off` in `apps/server/.env`.

## Run the sample

The repository has a small app to try it on, a shopping list.

```sh
node examples/sample/app.mjs           # http://localhost:4400
```

1. Open the dashboard at http://127.0.0.1:4310.
2. Under **Projects**, enter the full path of `examples/sample` and press **Add project**.
3. Open the project and press **Run** beside "Add an item".

The job page shows each step as it is done, a screenshot after it, and then each check with
what the model saw. The run takes about ten seconds and uses about 45,000 input tokens.

## Test your own app

1. Start your app, or let qa-gard do it with [`start`](configuration.md#starting-the-app).
2. In its repository, make a `.qa-gard` folder with a [`config.yml`](configuration.md) that
   says where the app answers, and one [flow file](flows.md) in `.qa-gard/flows`.
3. Add the repository as a project in the dashboard, and run the flow.

Run flows against a test copy of your app, never against production: a run really clicks
and submits.

Next: [Concepts](concepts.md), [Flows](flows.md).
