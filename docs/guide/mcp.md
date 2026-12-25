# Driving qa-gard from a model

A model that edits code, such as Claude Code or Claude Desktop, can drive qa-gard through its
MCP server: add a repository, scan it, write and try flows, run them, read what failed and
why, fix the code, and run again. The division of work is fixed: qa-gard finds and reports,
and the model that drives it fixes the app. qa-gard never edits the tested code.

The MCP server does no testing itself. It is a small program the client starts, and it calls
the qa-gard server, so that server must be running (`pnpm start`). Everything a model starts
is a job like any other: it shows in the dashboard, where you can follow it and stop it.

## Connecting a client

For Claude Code, in the folder you work in:

```sh
claude mcp add qa-gard --env QA_GARD_TOKEN=<the token> -- pnpm --silent --dir /full/path/to/qa-gard mcp
```

For Claude Desktop and other clients, in their MCP settings (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "qa-gard": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/full/path/to/qa-gard", "mcp"],
      "env": { "QA_GARD_TOKEN": "the token" }
    }
  }
}
```

`--silent` matters: the client reads the program's output, and without it pnpm writes a line
of its own there first. On Windows a client that cannot start `pnpm` by name takes
`"command": "cmd"` with `"args": ["/c", "pnpm", "--silent", "--dir", "C:\\path\\to\\qa-gard", "mcp"]`.

| Variable | What it is |
|---|---|
| `QA_GARD_URL` | Where the qa-gard server is. By default `http://127.0.0.1:4310` |
| `QA_GARD_TOKEN` | The token to sign in with. Not needed when the server runs with [`QA_GARD_AUTH=off`](sign-in.md#without-sign-in) |

## The token

The qa-gard server asks who is calling. On the machine that has its data folder, this prints
a token for an account that exists:

```sh
pnpm mcp-token ana@example.com            # good for 90 days
pnpm mcp-token ana@example.com --days 7
```

The token is the last line. It is a session of that account: whoever has it can do what that
person can, so keep it like a password, in the client's settings and never in a repository.
It ends when its days are over, and together with the account's other sessions when the
password is changed.

## What the model can do

| Tool | What it does |
|---|---|
| `status` | Whether the server answers, who the connection is, and whether runs are real or a demo |
| `list_projects`, `add_project`, `get_project`, `get_flow` | The repositories, and what the `.qa-gard` folder of one holds: config, flows, drafts, questions, goals, test accounts by role (never a password), the latest jobs |
| `scan`, `explore`, `propose_flows` | [The app model](app-model.md): read the repository, walk the running app, propose flows as drafts |
| `answer_question` | Answer a question the scan could not |
| `draft_flow`, `save_draft`, `try_draft`, `reword_step`, `accept_draft`, `reject_draft` | [Write a flow](authoring.md): draft it for a goal, try it against the app, reword a step that could not be done, move it to the suite |
| `run_flow` | Run a flow of the suite to a verdict. With `device: phone`, on a [phone-sized touch screen](screens.md) |
| `repeat_flow` | Run one flow several times over, to see whether its verdict is the same each time: `unstable` when the runs disagree |
| `run_suite`, `wait_for_suite` | Run every flow of the suite, or the ones named, one after the other, and report each: the verdict, the checks that failed, the step a run could not do |
| `pause_suite`, `resume_suite`, `stop_suite` | Hold such a run after the current step, let it go on, or end it |
| `list_groups` | The [flow groups](flow-groups.md) of git projects, with their branch, state and latest run |
| `get_job`, `wait_for_job`, `stop_job`, `get_screenshot` | Follow a job, stop it, and look at a screenshot it kept |
| `pause_job`, `resume_job` | Hold one job after its current step, and let it go on |
| `update_group` | Bring a [flow group](flow-groups.md) to the tip of its branch and run its setup, as a job |
| `get_spend` | What a project's calls to a model cost: in all, today and by day |
| `hunt_app` | [Look for bugs in the whole app](break-testing.md#looking-for-bugs-in-the-whole-app), with no flow to start from. Findings become drafts. Only against a test environment |
| `get_breaks`, `write_breaks`, `run_break`, `run_breaks`, `hunt` | [Break testing](break-testing.md), only against a test environment. `run_breaks` reports the attempts like a suite, and `wait_for_suite` goes on waiting for them |

A tool that starts a job waits for it, by default 45 seconds, and then answers with what
there is and `finished: false`; `wait_for_job` goes on waiting, and `wait_for_suite` for a run
of the suite. Clients give up on a call
after a while, which is why the wait is short and can be repeated.

What comes back for a run is what the dashboard shows: each step with what was done, each
check with what was expected and what was seen, the name of its screenshot, and the cost.

Flows share the app and its data, so the suite runs them one at a time, in the order of their
file names or the order given. A flow whose test account is missing is skipped, with the
reason, and the rest still runs. Stopping the suite, or one of its runs, ends it: the flows
after it are reported as not run. So does the project's [spending limit](cost.md#a-spending-limit);
the report says how the set `ended`, what it `spent` and its `limit`. Waiting returns at once
while a set is paused. A restart of the server ends it as `interrupted`, and its report can
still be read. The limit itself is set in the dashboard, not by a tool.

`get_project` names the latest run of the suite, so one started in the dashboard can be paused
or stopped. A [flow group](flow-groups.md) is given wherever a tool takes `project`: by its id,
as `project/group`, or by its name when only one has it. `run_suite` on a group first brings its
checkout up to date, and answers with `preparing` while that goes on.

## What the model cannot do

Some things stay with a person, because a model that both writes the tests and fixes the
code could otherwise make a run pass without fixing anything:

- **Confirm a guess.** A check marked `guess` rests on the implementation alone. A draft
  with one is not accepted; you confirm or reword it in the dashboard.
- **Change or delete a flow of the suite, or mark one as reviewed.** There is no tool for
  these. The flow files are in the repository, so a model with access to it can still edit
  them: read the diff of `.qa-gard/flows` like any other part of its change.
- **See or set the password of a test account.** Accounts are saved in the dashboard or come
  from the environment ([Logging in](login.md)).
- **Invite or remove people.**
- **Add a git project, make or delete a flow group, or change its `config.yml` or app
  environment.** These name commands that run on the qa-gard machine.

The model is also told, with the tools, to fix the app and not the flow, and to say so when
it believes a flow is wrong.

## Cost and safety

Runs that a model starts cost the same as runs you start ([Cost](cost.md)), on the server's
API key, and a model in a loop can start many: a scan, drafts, tries, runs after every fix.
Watch the first sessions in the dashboard.

A run acts for real in the tested app ([Security](security.md)). Point `baseUrl` at a test
environment before you let a model run flows on its own.
