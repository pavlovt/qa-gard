# kvesto, 2026-12-25

The seeded-bug measurement on a second real app: five flows, five old bugs put back, one run
per cell. 30 runs of `pnpm measure` (qa-gard 0.20.5), `claude-sonnet-5-6` for steps and checks.
Numbers per run are in
[measure-claude-sonnet-5-6-claude-sonnet-5-6.json](measure-claude-sonnet-5-6-claude-sonnet-5-6.json).

| | |
|---|---|
| False passes | 0 of 5 runs that should have failed |
| False fails | 0 of 25 runs that should have passed |
| Runs without a verdict | 0 |
| Missed bugs | none |
| Time per run | 28 s |
| Cost per run | $0.094 ($2.82 for the 30) |
| Tokens | 2.75 million in, 42 thousand out |

| Bug | The flow that should fail | How it failed |
|---|---|---|
| `text-threshold`: 10 is not more than a threshold written as "9" | `big-group-contact` | check `asked` |
| `pattern-one-line`: a pattern accepts an answer of which one line matches | `voucher-code-only` | check `refused` and never rule `accepted` |
| `reached-not-shown`: a question counts as reached by people never shown it | `reached-count` | check `asked-one` |
| `approval-kept`: a corrected expense stays approved without the next approval | `corrected-expense` | check `waiting` and never rule `approved` |
| `suppressed-size`: a report hides a small group and still tells its size | `small-report` | never rule `size` |

The longest flow, `corrected-expense` with four steps and a login, costs most: 44 to 68
seconds and $0.17 to $0.23 per run. The shortest cost $0.03 to $0.07.

## What these numbers do not say

- **The flows were not written blind.** The bugs were picked first and each flow aims at one.
- **The flows were tried before the paid runs.** A script without a model walked the same
  screens on the clean app and with each bug, and two flows were reworded after it: they
  described screens that do not look like that. The clean pass then needed no rewording.
- **One run per cell.** It does not measure how often a verdict changes.
- **The bugs are ones a browser can show.** Four are from kvesto's bug hunt of 23 findings and
  one is from its changelog. Races, exports, file imports and recording were not tried.

## How it was run

`.qa-gard/start.mjs` in kvesto starts the built server with its data in memory. The bugs have no
switch in kvesto's packages, because their logic also runs in the browser of whoever embeds
them: `.qa-gard/bugs.mjs` holds the old code, and the test copy gets it as it loads. A bug whose
place is no longer in the build stops the start.

```sh
pnpm measure <kvesto> --out docs/measurements/kvesto
```

It needs `pnpm build` in kvesto and the account of its `.qa-gard/test-account.env` in the
environment, and it overwrites the file above.

## What it found

No verdict was wrong, so the faults came from preparing the runs and from their screenshots:

- kvesto: the results said "1 responses", and a review status was shown as its id, `in-review`,
  in every language. Both are fixed there.
- qa-gard: `pnpm measure` threw away what a failed check had seen, which
  [the guide](../../guide/measuring.md) says to read, and the step a run stopped at; and it had
  no spending limit. Both are fixed in 0.21.0.
