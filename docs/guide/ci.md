# Running in CI

The dashboard is for writing flows and reading runs. In a pipeline you want one command
that runs the suite and says yes or no:

```sh
pnpm suite path/to/your/repository
```

It reads the same `.qa-gard` folder, runs each flow in a headless browser, one after the
other, prints a report, and ends with an exit code.

| Exit code | Meaning |
|---|---|
| 0 | Every run passed |
| 1 | A run ended against the app: a check failed, or a step of a flow could not be done |
| 2 | Nothing ended against the app, but something has no verdict: an error, a missing test account, a break attempt that could not be carried out, no flow to run |

## Options

| Option | What it does |
|---|---|
| `--flows a,b` | Run only these flows, by id |
| `--devices desktop,phone` | The [screens](screens.md) to run on, one after the other: every flow on the first, then on the next. Left out, a desktop. A run on a phone is `<flow>@phone` in the report |
| `--breaks` | Also run the [break attempts](break-testing.md) of those flows. Only against a test environment |
| `--limit <usd>` | Stop when the runs have cost this much in all, at list prices. The run that is going ends with no verdict, and the rest is listed as not run. The exit code is 1 when something had failed by then, else 2; also 2, before anything runs, for a model whose price is not known. See [Cost](cost.md#a-spending-limit) |
| `--base-url <url>` | Test the app at this address instead of the `baseUrl` of `config.yml`: a preview deployment, a port CI chose. Nothing is started: someone else runs the app there |
| `--out <folder>` | Write `report.md`, `report.json` and the screenshots of every run there |

A flow file that cannot be read is a run without a verdict in the report, with what is
wrong in the file, and the other flows still run. The build is not green: in CI a flow that
silently does not run would be worse than a red build.

## What it needs

- `ANTHROPIC_API_KEY` in the environment. Runs cost what they cost in the dashboard: see
  [Cost](cost.md).
- The tested app, running and reachable from the job. Start it in an earlier step, or let
  the suite do it: with [`start`](configuration.md#starting-the-app) in `config.yml` and no
  `--base-url`, it starts the app once for all runs and ends it afterwards. The app's
  dependencies must be installed first, and it does not get the `QA_GARD_*` variables.
- Chromium for Playwright: `pnpm --filter @qa-gard/browser exec playwright install chromium`.
- For flows that [log in](login.md), the account of each role in the environment:
  `QA_GARD_ACCOUNT_<ROLE>_USERNAME`, `_PASSWORD` and, with a one-time code, `_TOTP`. For an app
  that logs in [by e-mail](login.md#codes-and-links-by-e-mail), its mail settings point at the
  port of `login.inbox` in the pipeline too.

## The report

The report is Markdown: a line of totals, a table of the runs, and for each run that did
not pass what went wrong, with the evidence.

- With `--out`, it is `report.md` in that folder.
- On GitHub Actions it is also written to the job's summary page, without any setting.

## A GitHub Actions workflow

This runs the suite on every pull request and posts the report as a comment. It assumes
your app starts with `npm start` on port 3000; change those lines.

```yaml
name: qa-gard
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  flows:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          repository: your-org/qa-gard   # where you keep qa-gard
          path: qa-gard
      - uses: pnpm/action-setup@v4
        with:
          package_json_file: qa-gard/package.json
      - uses: actions/setup-node@v4
        with:
          node-version: 24

      - name: Start the app
        run: |
          npm ci
          npm start &
          npx wait-on http://localhost:3000

      - name: Install qa-gard
        working-directory: qa-gard
        run: |
          pnpm install --frozen-lockfile
          pnpm --filter @qa-gard/browser exec playwright install --with-deps chromium

      - name: Run the flows
        working-directory: qa-gard
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
          QA_GARD_ACCOUNT_ADMIN_USERNAME: ${{ secrets.QA_ADMIN_USERNAME }}
          QA_GARD_ACCOUNT_ADMIN_PASSWORD: ${{ secrets.QA_ADMIN_PASSWORD }}
          QA_GARD_ACCOUNT_ADMIN_TOTP: ${{ secrets.QA_ADMIN_TOTP }}
        run: pnpm suite .. --base-url http://localhost:3000 --out ../qa-gard-report

      - name: Post the report on the pull request
        if: always() && github.event.pull_request.head.repo.full_name == github.repository
        env:
          GH_TOKEN: ${{ github.token }}
        run: gh pr comment ${{ github.event.pull_request.number }} --body-file qa-gard-report/report.md --edit-last --create-if-none

      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: qa-gard-report
          path: qa-gard-report
```

Three things about it:

- **Secrets and forks.** A pull request from a fork does not get your secrets, so the run
  step fails there with "ANTHROPIC_API_KEY is not set". That is the right outcome: do not
  switch to `pull_request_target` to get round it, because that would run a stranger's
  code with your key.
- **The test database.** The suite acts for real in the app it is pointed at. Start the
  app in the job with seed data, or point `--base-url` at a preview made for the pull
  request. Never at production.
- **Cost.** Every push to the pull request runs every flow. `--flows` with the few that
  matter most keeps that small, with the whole suite on a schedule.

## Break attempts in CI

`--breaks` adds the saved break attempts of the flows. They are refused unless the address
is on the job's own machine or `config.yml` says `environment: test`, as in the
dashboard. An attempt that broke the app ends the command with 1, like a failed check.

Writing attempts and free exploration are not part of the command: they produce files for
a person to read, so they belong in the dashboard.
