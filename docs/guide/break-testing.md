# Break testing

A flow says what a user is meant to be able to do, and a run of it tells you whether they
still can. Break testing asks the opposite question: what can a user do that the app
should not let happen?

A **break attempt** is a variant of a flow that tries one such thing: submit the form
empty, press the button twice, go back after paying, open the page without logging in,
lose the network halfway. It **passes when the app held up** and fails when it broke.

> Break attempts are destructive by design. They run only against a test environment: see
> [Where break attempts may run](#where-break-attempts-may-run).

## What decides that the app broke

Three things are judged at the end of a break attempt. All must pass.

1. **The attempt's own checks.** What holding up looks like for this attack: "The list
   still has exactly one 'eggs'".
2. **The flow's `never` rules.** What must not be true after anything a user does. You
   write them once on the flow, and every attempt on it is judged by them:

   ```yaml
   never:
     - id: no-unpaid-order
       expect: An order exists without a payment
     - id: no-other-users-data
       expect: The page shows an address that belongs to another user
   ```

   Add them in the flow's editor, under **Never**, or in the flow file. They are judged in
   ordinary runs of the flow too.
3. **The generic checks.** Four things no app should do, checked in every run without
   anyone writing them:

   | Check | Fails when |
   | --- | --- |
   | No server error | A request was answered with a status of 500 or more |
   | No uncaught error | The page threw an error nothing caught |
   | Not blank | The page shows no text and no control |
   | Nothing left loading | Something still says it is busy five seconds after the last step |

   These are observed by the browser, not judged by the model, so they cost nothing.

## Strategies and coverage

Attacks are not free-form. There is a fixed list of 19 strategies in five groups, and each
is tried on each step of the flow:

| Group | Strategies |
| --- | --- |
| Input | Empty value, value at the edge, far too long, wrong kind of value, markup or query text |
| Sequence | Skip the step, do it twice, go back, reload, jump ahead by address |
| State | Needed data is missing, stale page, changed elsewhere, session ended |
| Role | Not logged in, wrong role |
| Environment | Slow network, a request fails, no network |

That makes a table with one cell per strategy and step, and the table is the coverage. A
cell is in one of five states:

| Mark | State | Meaning |
| --- | --- | --- |
| ✓ | held | An attempt ran, and the app held up |
| ✗ | broke | An attempt ran, and the app broke |
| ● | not run yet | An attempt is written and has no verdict |
| – | does not apply | The strategy makes no sense on that step, with the reason |
| · | nothing written | Nobody has looked at this cell yet |

So "we tried 40 things" becomes a statement you can check: which things, on which steps,
and what is still untouched.

## Writing the attempts

Open a flow's **Break testing** page from the project page or the flow editor, and press
**Write break attempts**. The model goes through the empty cells with what the
[app model](app-model.md) knows, and for each one writes an attempt, says why the strategy
does not apply, or leaves it for later. It writes at most 12 attempts per job, the most
damaging first, and costs a few cents. **Write more** fills further cells and keeps what
is there.

This happens once. The attempts are saved to `.qa-gard/flows/<flow>.breaks.yml`, and from
then on they are run exactly as written: the same attack every time, so a result that
changes means the app changed. Read them, and **remove** the ones that are not worth
running. You can also edit the file by hand.

```yaml breaks
flow: add-item
variants:
  - id: add-twice-quickly
    title: Double-clicking Add lists the item once
    strategy: sequence-double-submit
    step: add
    steps:
      - id: add
        do: Type "oat milk" in the Item field and double-click Add
    checks:
      - id: listed-once
        expect: The list has exactly one "oat milk"
  - id: add-empty
    title: An empty item is not added
    strategy: input-empty
    step: add
    steps:
      - id: add
        do: Leave the Item field empty and press Add
        mayRefuse: true
    checks:
      - id: nothing-added
        expect: The list has no empty row
  - id: add-offline
    title: Adding offline is not shown as done
    strategy: environment-offline
    step: add
    steps:
      - id: add
        do: Type "oat milk" in the Item field and press Add
    checks:
      - id: says-so
        expect: The page says the item could not be saved
    faults:
      - kind: offline
        from: add
skipped:
  - strategy: role-wrong
    step: add
    why: The app has no user roles
```

| Field | Meaning |
| --- | --- |
| `flow` | The id of the flow the attempts are on |
| `variants[].strategy`, `step` | The cell of the table the attempt fills |
| `variants[].steps` | The whole run, from a fresh browser: the lead-up, then the attack |
| `variants[].checks` | What holding up looks like. At least one |
| `variants[].role` | The kind of user, when it differs from the flow's |
| `variants[].faults` | What is wrong with the network, and from which step |
| `variants[].found` | For a finding of free exploration: what the model saw |
| `skipped` | The cells where a strategy does not apply, with the reason |

### A step the app may refuse

In an ordinary flow, a step that cannot be done fails the run. In an attack, the app
refusing is often the right outcome: the form will not submit, the page sends you to log
in. Mark such a step with `mayRefuse: true`. If the app refuses it, the steps after it are
left out and the checks decide. The job page shows the step as **Refused by the app**.

A step without the mark that is refused still fails the run, and so does a marked step the
model could not find a way to do at all: that is a broken attempt, not an app that held.

### Faults

| Fault | What it does |
| --- | --- |
| `{ kind: slow, ms: 3000 }` | Every request waits that long first |
| `{ kind: fail, url: /api/orders }` | Requests whose address contains the text fail. Without `url`, every request but page loads fails |
| `{ kind: offline }` | The browser has no network |
| `{ kind: signed-out }` | The session ends: the browser loses its cookies, and the page stays as it was. The app finds out with its next request, as it does when a session runs out while a form is open |

`from` is the id of the step the fault starts at. Without it, the fault is on from the
start. Faults end before the checks, so the checks see what the app made of the failure,
with the network back. The cookies of `signed-out` do not come back: the checks look at the
app as a visitor would, unless a step logged in again.

## Running them

**Run** runs one attempt, **Run all** runs them one after the other. One such set, or one
run of the suite, works on an app at a time. Each attempt is a job like
any run: you can follow it, pause it and stop it, and it shows the steps, the checks, the
`never` rules marked **Never** and the generic checks marked **Always**. The set itself is
paused, resumed and stopped on the project page, and the project's
[spending limit](cost.md#a-spending-limit) holds for it.

A break attempt's badge says **held** or **broke** where a run's says passed or failed.
The table shows the latest result of each attempt. A result counts only while the attempt
is as it was run: edit an attempt, or a `never` rule of its flow, and it has no verdict
until it runs again.

When an attempt breaks the app, you have a reproduction: the steps are in the file, the
evidence and a screenshot are on the job page. Fix the app and run the attempt again. Keep
the attempt: it is now a regression test for that bug.

## Free exploration

The strategy table covers the attacks anyone would list. **Free exploration**, at the
bottom of the Break testing page, is for the rest. The model uses the app around the flow
as a curious tester would, with no script, aiming first at the flow's `never` rules and
then at anything a user would call broken. It is told which attempts exist, so that it
looks for what they miss, and it can ask the browser for the server errors and uncaught
errors the page did not show.

You give it a **budget** of 20, 40 or 80 turns. A turn is one answer of the model, usually
one or two actions in the browser. 40 turns cost roughly 30 to 60 cents with the default
model. When the budget is spent the hunt ends and keeps what it found.

Around a flow whose `role` [logs in](login.md), the hunt is logged in with that role's test
account first, which is not part of the budget.

Each finding is saved to the same `.breaks.yml` file as a break attempt, with a `found`
line that says what the model saw:

```yaml breaks
flow: add-item
variants:
  - id: add-different-case
    title: The same item in capitals is a duplicate
    strategy: input-boundary
    step: add
    found: After adding "rye 7", adding "RYE 7" made a second row. The list showed both.
    steps:
      - id: add
        do: Add "rye 7" to the list
      - id: add-capitals
        do: Add "RYE 7" to the list
        mayRefuse: true
    checks:
      - id: once
        expect: The list has one row for rye 7, in either spelling
```

A finding is a claim until it is run. It appears in the table with no verdict; **Run** it:

- **broke** means the finding was reproduced from a fresh browser. You have a bug with
  steps, evidence and a screenshot.
- **held** means it was not reproduced. The model may have been wrong, or it depended on
  data that is gone. Read both job pages before you remove it.

Whether a finding is a bug is your call. The model reports what it thinks a user would
call broken; a rule of your app it did not know about ("capitals are different items
here") is a reason to remove the attempt, and to answer a question in the
[app model](app-model.md) so that the next hunt knows.

### Looking for bugs in the whole app

A hunt around a flow stays near that flow, and an app has ground no flow goes to. **Look for
bugs**, beside **Explore the running app** on the project page, hunts with no flow to start
from. The model is told what is known about the app and which flows and drafts exist, and
spends most of its 40 turns where none of them goes: the pages none opens, the forms none
fills in, what happens when two features meet.

- It looks as a visitor, or as the role you choose beside the button, logged in with that
  role's [test account](login.md) first.
- **Each finding is saved as a draft**: a flow that reproduces it from a fresh browser, with
  checks that say what the app should have done. Those checks fail until the bug is fixed.
  The draft's reason ("why") is what the model saw.
- A finding is a claim until it is run. **Try** the draft: a try that **fails** on the check
  the model wrote has reproduced the finding. One that passes has not: remove the draft, or
  read the job to see why.
- **Accept** a reproduced finding to keep it in the suite as a test of the fix. It fails
  until the fix is in, so the suite is red until then: accept it when someone is going to
  fix it, and leave it a draft otherwise.
- Like break attempts, it runs only against a [test environment](#where-break-attempts-may-run).
- It costs what a hunt around a flow costs, and is not capped by the spending limit.

Over MCP it is `hunt_app`, and over the API `POST /api/projects/<id>/hunt` with `turns` and,
to look as a role, `role`.

## Where break attempts may run

An attempt submits junk, double-submits and fails requests on purpose, and free
exploration does whatever it thinks of. Against a real
system that means junk orders and confused customers. So the server refuses to start one
or a hunt unless the project is a test environment:

- an app on this machine (`localhost`, `127.0.0.1`, a name ending in `.localhost` or
  `.test`) counts as a test environment;
- anything else does not, until you say so in `.qa-gard/config.yml`:

  ```yaml
  environment: test
  ```

- `environment: production` refuses break attempts even on this machine.

Ordinary runs of flows are not affected by this setting.

## What it does not do yet

- The app's data is reset between attempts only when `config.yml` has a
  [`reset` command](configuration.md#resetting-the-test-data). Without one the model is told
  so, and gives each attempt its own values, but an attempt can still meet what an earlier one
  left. When a result surprises you, read the evidence: it says what was on the page.
- "Changed elsewhere" and "stale page" are written as steps with a second tab: a run may
  have up to four. Attempts written before 0.19.0 had one tab only, and often marked these
  cells as not applicable: write the attempts of the flow again to fill them.
- "Session ended" uses the `signed-out` fault, which removes the browser's cookies. An app
  that keeps its session somewhere else (in the page's local storage) is not signed out by
  it: there the attempt is written as steps.
