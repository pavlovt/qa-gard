# Measuring

A flow that always passes is worth nothing, and so is one that fails at random. Measuring
answers one question with numbers: when the app is broken, do the flows say so, and when
it is not, do they stay quiet?

## How it works

You put bugs into your app on purpose, one at a time, and say which flows should notice
each one. qa-gard then runs every flow against the app with no bug in it, and again with
each bug in. Every run starts the app itself, clean, and ends it afterwards.

Each run falls into one of five outcomes:

| Outcome | The app | The flow | Meaning |
|---|---|---|---|
| caught | has a bug this flow covers | failed | Right. |
| **false pass** | has a bug this flow covers | passed | The worst outcome: a bug went through. |
| clean pass | has nothing this flow covers broken | passed | Right. |
| **false fail** | has nothing this flow covers broken | failed | Costs trust: people stop reading failures. |
| no verdict | either | error or stopped | The run could not finish. |

## Describe the bugs: `.qa-gard/measure.yml`

```yaml measure
# Starts the app, in the repository's folder. It is ended after each run.
start: node app.mjs
bugs:
  - id: count-off-by-one
    what: The count is one more than the number of items
    env: { SAMPLE_BUG: count-off-by-one }
    caughtBy: [add-item]
  - id: duplicate-allowed
    what: The same item can be added twice
    env: { SAMPLE_BUG: duplicate-allowed }
    caughtBy: [no-duplicates]
```

| Field | What it is |
|---|---|
| `start` | The command that starts the app. It must answer at the `baseUrl` of `config.yml`, or at `start.readyUrl` when the config has one. It is used instead of `start.command`. It does not get the `ANTHROPIC_*` and `QA_GARD_*` variables. |
| `bugs[].id` | Lower-case letters, digits and hyphens. |
| `bugs[].what` | What is wrong, in one sentence. |
| `bugs[].env` | The environment that starts the app with this bug in it. |
| `bugs[].caughtBy` | The flows that should fail. Every other flow should still pass. |

A bug is switched on by the environment, so your app needs a place where it reads that
variable and misbehaves. Keep those switches out of production builds. Good bugs to seed
are ones you have really had: take them from your bug tracker.

## Run it

```sh
pnpm measure <repository>
pnpm measure <repository> --steps claude-haiku-5-5        # another model for the steps
pnpm measure <repository> --checks claude-haiku-5-5       # another model for the checks
pnpm measure <repository> --repeat 3 --out docs/measurements
pnpm measure <repository> --limit 5                       # US dollars, for all the runs together
```

It needs `ANTHROPIC_API_KEY`, and nothing may be listening at `baseUrl`. It spends real
tokens: flows × (bugs + 1) × repeat runs. It exits with 0 only when there was no false
pass, no false fail and no run without a verdict.

A flow whose `role` is in `login.roles` starts logged in, as in a normal run: the account
comes from `QA_GARD_ACCOUNT_<ROLE>_USERNAME` and `_PASSWORD` (and `_TOTP`, `_EMAIL`) in
the environment, and a config with `login.inbox` has the test inbox listening. An account
that is missing stops the measurement before the first run. See [Logging in](login.md).

With `--out` the file is written after every run, so a measurement that breaks off keeps
what it has paid for. For each failed check it has what the model saw (`evidence`), and for a
run that ended at a step it could not do, that step and why (`stopped`).

With `--limit` the run that reaches the limit is cut short and not counted, no next one
starts, and the exit code is 2. A last answer that is on its way can go slightly over it.

## Reading the numbers

- **False passes** are counted out of the runs that should have failed. Anything above
  zero means a flow is missing a check, or a check is too vague to fail.
- **False fails** are counted out of the runs that should have passed. Look at which check
  failed and read its evidence: often the model noticed something real that this check was
  not about.
- **Missed bugs** are bugs no flow caught in any run. Each one is a flow or a check you
  have not written yet.
- One run per cell proves little. Use `--repeat` before you trust a rate, and before you
  change a model.

## What the sample app measured

Two flows, five seeded bugs, one run per cell: 12 runs per pair of models, on 2026-12-24.

| Steps | Checks | False passes | False fails | Seconds per run | Cost per run |
|---|---|---|---|---|---|
| claude-sonnet-5-6 | claude-sonnet-5-6 | 0 of 6 | 0 of 6 | 14 | $0.039 |
| claude-haiku-5-5 | claude-sonnet-5-6 | 0 of 6 | 0 of 6 | 12 | $0.032 |
| claude-haiku-5-5 | claude-haiku-5-5 | 0 of 6 | 1 of 6 | 10 | $0.003 |

What this does and does not show:

- Every seeded bug was caught by every pair of models, including the subtle one where the
  app refuses a duplicate in words and adds it all the same.
- The one false fail: with the count bug in, Haiku failed the check "eggs is on the list
  exactly once" of a flow that is not about the count. It had noticed the wrong count.
- Haiku for the steps alone saves little here, because the checks are most of the cost.
- These are 12 runs on a toy app with one-action steps. They say the method works. They do
  not say how qa-gard does on your app: measure that with your own bugs.

On a real app, brace-cms, with five flows of a few steps each, five real bugs put back and
both jobs on claude-sonnet-5-6: 0 false passes of 5, 0 false fails of 25, 30 seconds and
$0.087 per run. The flows were written knowing the bugs, and two of them failed falsely on
the clean app until their steps were reworded: see `docs/measurements/brace-cms`.

On a second one, kvesto, measured the same way: 0 false passes of 5, 0 false fails of 25, 28
seconds and $0.094 per run. See `docs/measurements/kvesto`.

The full results are in `docs/measurements`. See also [Cost](cost.md).
