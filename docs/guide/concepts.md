# Concepts

**Project.** A repository on your machine that qa-gard tests. What qa-gard knows about it
lives in the repository's `.qa-gard` folder, which you commit.

**Flow.** One user journey through the app: a goal, steps in plain words, and checks. Each
flow is a file in `.qa-gard/flows`. See [Flows](flows.md).

**Step.** One action, as you would tell it to a person: "Add oat milk to the list". The
model works out what to click and type.

**Check.** One thing that must be true when the steps are done: "The list shows oat milk".
The model looks at the page, decides, and says what it saw.

**Verdict.** How a run ended. It comes from the checks alone, never from how the steps
seemed to go:

| Status | Meaning |
|---|---|
| `passed` | Every step was done and every check held. |
| `failed` | A step could not be done, or at least one check did not hold. |
| `stopped` | You stopped it. |
| `error` | It could not finish: the app did not answer, the model could not be reached, or the server restarted. |

A step that cannot be done ends the run at once, and no check is evaluated. Otherwise all
checks are evaluated, also after one has failed, so one run shows everything that is wrong.

A check the model could not decide has not passed. Doubt never counts as a pass.

**Job.** Anything the dashboard starts and follows. Today that is a run of a flow. A job has
a list of events, which is what the dashboard draws, and can be paused, resumed and stopped.

**Executor.** What drives the app during a run. The real one is Playwright with Claude: the
model uses the browser through Claude's browser tool. The demo executor opens no browser
and reports every check as not passed. Every job shows which executor ran it.

**Evidence.** For each step and check, a note in the model's words and a screenshot of the
page as it was left.

## Draft

A flow that is not part of the suite yet: one you are writing in the dashboard, or one a
job proposed. It lives in `.qa-gard/drafts` and is never run with the suite. See
[Writing flows in the dashboard](authoring.md).

## Break attempt

A variant of a flow that tries what the app should not allow: an empty form, a double
click, the wrong role, a network that fails. It passes when the app held up. A flow's
`never` rules say what must not be true after any of them. See
[Break testing](break-testing.md).

## App model

What qa-gard knows about the app before it opens it, as facts with their source. See
[The app model](app-model.md).
