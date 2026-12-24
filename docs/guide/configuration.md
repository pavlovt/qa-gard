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
| `login` | no | `url`, `roles` and `hint`: which roles start a run logged in. The accounts are not in this file. See [Logging in](login.md). |
| `start` | no | `command` and `readyUrl`, for qa-gard to start the app itself. Recorded, not acted on yet. |

There are no secrets in this file: it is committed.

The other files of `.qa-gard` are described where they are used: `flows/` in
[Flows](flows.md); `flows/<id>.breaks.yml` in [Break testing](break-testing.md); `knowledge/app.yml` and `questions.yml` in
[The app model](app-model.md); `drafts/`, `rejected.yml`, `review.yml` and `knowledge/goals.yml` in
[Writing flows in the dashboard](authoring.md); `measure.yml` in [Measuring](measuring.md).

## The server: environment

Set these in the environment, or in `apps/server/.env` (see `.env.example` beside it).

| Variable | Default | What it is |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Your Claude API key. Without it the server is in demo mode. |
| `QA_GARD_EXECUTOR` | `auto` | `auto` uses Claude when there is a key. `claude` and `demo` force one. |
| `QA_GARD_HEADED` | `false` | `true` shows the browser window of each run. |
| `QA_GARD_DATA` | `.qa-gard-data` in your home folder | Where the run history and screenshots are kept. |
| `QA_GARD_AUTH` | `on` | `on`: people sign in. `off`: no login, only on this machine. See [Signing in](sign-in.md). |
| `QA_GARD_HOST` | `127.0.0.1` | The address the server listens on. Another one needs `QA_GARD_AUTH=on`. |
| `QA_GARD_ORIGIN` | none | The address people open the dashboard at, when a proxy changes the `Host` header. |
| `PORT` | `4310` | The server's port. The dashboard's development server expects this one. |
| `QA_GARD_DEMO_DELAY` | `1500` | How long the demo executor waits per step, in milliseconds. |
