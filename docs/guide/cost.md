# Cost

## What is billed

Every step and every check is a conversation with a model, and each call in it is billed
by its tokens, under your own Claude API key. A step takes about three calls: look at the
page, act, report. A check takes about two.

Each call sends the definition of the browser tool again, about 6,600 tokens, plus the
conversation so far. That is where most of the input goes, and it is why a flow of two
steps and two checks uses about 50,000 input tokens for about 1,000 of output.

## What a run costs

Measured on the sample app (see [Measuring](measuring.md)), per run of one flow:

| Steps | Checks | Cost per run |
|---|---|---|
| claude-sonnet-5-6 | claude-sonnet-5-6 | $0.039 |
| claude-haiku-5-5 | claude-sonnet-5-6 | $0.032 |
| claude-haiku-5-5 | claude-haiku-5-5 | $0.003 |

The job page shows the cost of a job so far, and the tokens per model. It is an estimate
at list prices; your invoice is what counts.

List prices, in US dollars per million tokens, read on 2026-12-24:

| Model | Input | Cache write | Cache read | Output |
|---|---|---|---|---|
| claude-opus-5-6 | 4 | 5 | 0.20 | 20 |
| claude-sonnet-5-6 | 2 | 2.50 | 0.10 | 10 |
| claude-haiku-5-5 | 0.10 | 0.125 | 0.01 | 0.50 |

Haiku 5.5 costs five times as much for a prompt over 100,000 tokens. A step or a check
stays far below that.

The project page adds it up for the project, in all, today and by day: every job, and the
drafting of flows.

## A spending limit

A project can have a spending limit. It holds for a set of runs (**Run all**, **Run 3 times**,
all break attempts on a flow, a start by the [schedule](automation.md)) and, each on its own,
for every other job: a single run, a scan, an exploration, a proposal, a hunt. A schedule is refused without one. Set it on the project page, in US dollars at list
prices (it takes the permission to change project settings); empty means no limit. A set keeps the limit it started with.

The cost is counted after every call to a model. When the set has spent the limit, the run
that is going is stopped with no verdict, and no next run starts. The set can end a little
over the limit: by the call that crossed it. A call that was cut off may be billed and not
counted.

A limit cannot be kept for a model whose price is not in the table above, so such a set is
refused, or stopped at that model's first call. A draft written from a goal is one call and
is not capped. Before 0.20.0 only sets were. In CI, give [`pnpm suite --limit`](ci.md#options).

## What an exploration costs

[Exploring the running app](app-model.md#exploring-the-running-app) is one long
conversation per walk, of up to 60 turns: one walk as a visitor, and one for each role that
has a test account, with up to 20 more turns to log in. The limit is per walk, so the cost
grows with the number of roles: with two roles, expect about three times the cost of the
visitor's walk alone. To explore as a visitor only, remove the test accounts, or leave
`login` out of `config.yml`.

[Free exploration](break-testing.md#free-exploration) around a flow whose role logs in spends
up to 20 turns on that, beside its budget.

## What qa-gard already does to keep it low

- **The prompt cache.** The tool definition, the system prompt and the earlier turns of a
  conversation are read from the cache at a twentieth of the input price (a tenth for
  Haiku). The job page shows how much of the input came from the cache.
- **A conversation per step.** The model is told in a few lines what earlier steps did,
  and does not carry their whole history, so the cost of a step does not grow with the
  length of the flow.
- **Text before pictures.** The model reads the page as text and takes a screenshot only
  when the look matters.

## How to make it cheaper

- **Choose the models per job** in [`config.yml`](configuration.md). The checks decide the
  verdict, so keep the stronger model there, and [measure](measuring.md) before you move
  the checks to a cheaper one.
- **Write decidable checks.** A vague check makes the model look around, and every look is
  a call.
- **One action per step.** A step that hides three actions takes more calls than three
  steps, and fails less clearly.
- **Run what changed.** A flow costs the same whether or not the code it covers changed.
