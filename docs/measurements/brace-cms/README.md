# brace-cms, 2026-12-24

The seeded-bug measurement on a real app: five flows, five bugs of an earlier bug hunt put
back, one run per cell. 30 runs, `claude-sonnet-5-6` for steps and checks. Numbers per run
are in [measure-claude-sonnet-5-6-claude-sonnet-5-6.json](measure-claude-sonnet-5-6-claude-sonnet-5-6.json).

| | |
|---|---|
| False passes | 0 of 5 runs that should have failed |
| False fails | 0 of 25 runs that should have passed |
| Runs without a verdict | 0 |
| Missed bugs | none |
| Time per run | 30 s (14.8 minutes of runs) |
| Cost per run | $0.087 ($2.60 for the 30) |
| Tokens | 2.73 million in, 49 thousand out |

| Bug | The flow that should fail | How it failed |
|---|---|---|
| `slug-marks-lost`: a Hindi slug loses its vowel signs | `hindi-title` | check `whole-words` |
| `slug-japanese-refused`: a Japanese title with ー cannot be saved | `japanese-title` | step `save` could not be done |
| `link-refused-says-sent`: "link sent" for a refused address | `mistyped-link` | check `told` and never rule `claims-sent` |
| `visitor-search-newest-only`: search misses all but the newest 500 | `find-old-visitor` | check `found` |
| `huge-page-error`: a huge page number gives a 500 | `past-last-page` | check `list` and the oracle `no-server-error` |

## The first pass, before the flows were fixed

The first run of the clean app failed 2 of 5 flows, both falsely ($0.46, in
`firstPassBeforeRewording` of the file). Both times the step was worded badly:

- "Open the address `/posts?page=…` of the admin" sent the model to `/admin/posts`. The
  admin is at the root.
- "Ask for a sign-in link for `ann@gmail`" read as something that must succeed, so the
  app's correct refusal became a step that could not be done.

The two steps were reworded to say when they are done, the clean pass was run again, and
the 30 runs above use those words. So the flows of a new app need a clean pass before
their failures mean anything. All runs together cost $3.06.

## What these numbers do not say

- **The flows were not written blind.** Whoever wrote them had picked the bugs first, and
  each flow aims at one. This shows that qa-gard reports a bug that a flow looks for and
  stays quiet otherwise, not that flows written without knowing the bug would find it.
- **One run per cell.** It does not measure how often a verdict changes.
- **The bugs are the ones a browser can show without luck.** Of the 32 confirmed bugs of
  the hunt, these five were chosen for that, and for opening no access rule if a switch
  were left on. Races, CLI and API-only findings were not tried.

## How it was run

The app is brace-cms 0.56.3 with its `.qa-gard` folder: `start.mjs` gives every start a
fresh database with test data, and `BRACE_SEEDED_BUG` names the bug. The runs went through
qa-gard 0.14.0's MCP server: for each bug a qa-gard server was started with that variable
in its environment, and one `run_suite` call ran the five flows, each with a freshly
started app, logged in where the flow has a role. A driver script did the calls, so no
model's tokens were spent on driving.

`pnpm measure` does the same from one command since 0.15.0:

```sh
pnpm measure <brace-cms> --out docs/measurements/brace-cms
```

It needs `pnpm build` in brace-cms and the account of its `.qa-gard/test-account.env` in
the environment, and it overwrites the file above. Its login was tested with a stand-in
for the model, not with a paid run.

## Seen on the way

After asking for a sign-in link, the login page also puts the typed address into the
password form's email field. A model noticed it during the first pass. It was not looked
into.
