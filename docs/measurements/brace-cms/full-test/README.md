# Full test of qa-gard 0.15.0 on brace-cms, 2026-12-24

Written by Claude Sonnet and fact-checked by Claude Opus against the server's database, the job
results and the source. Its corrections are included.

## Verdict

qa-gard is **already useful for finding bugs** in an app like brace-cms, and **not yet reliable
enough to trust its green and red on their own**.

- Break testing and hunting found three bugs and one inconsistency in brace-cms that yesterday's
  bug hunt does not seem to list (I searched it by keyword only). "Propose from what changed"
  caught a bug I put in on purpose.
- The nine flows it proposed by exploring mostly check that things work. They would have caught
  none of the five seeded bugs.
- Its most common wrong verdict is a message that disappears before the check looks: one of the
  nine flows, and two of the four "broke" results.
- Nobody checked the results that **passed** break testing, so how often it misses a real break
  is unknown.
- One security hole is worth closing, though it needs sign-in to be turned off.

## What was tested

- **The app:** the built brace-cms, with a fresh test database each time it started. 17 of the
  24 break attempts shared one running app, because I ran two sets at once, so they could have
  affected each other.
- **The repository qa-gard read:** a copy of brace-cms from before the commit that added our
  flows and seeded bugs, with the changelogs removed too.
- **What I wrote by hand, as a user would:** the start command and login in `config.yml`,
  answers to three of its six questions, one removed check, and the settings for the login tests.
- **Models:** the defaults. Opus 5.6 for the scan and both kinds of proposal, Sonnet 5.6 for the
  rest.
- **Cost:** about **$15.60** at list prices (I had estimated $12, range $8–18, cap $20). The
  jobs took about 50 minutes, plus setup.

Most things were run once, so a single pass or failure says little about how often it repeats.

## Results

| Part | Result | Cost |
|---|---|---|
| Scan of the repository | 43 facts, 6 questions, 90 s | $0.87 |
| Exploration, visitor and admin | 26 more facts, 9 proposed flows, 6 min | $1.06 |
| Trying the 9 flows | 8 passed, 1 wrong failure | $2.44 |
| Propose from what changed | 2 flows; the one I tried caught the change | $1.13 |
| Propose flows from goals | 10 more flows, not tried | $0.72 |
| Break attempts: writing | 12 for each of 2 flows | $0.26 |
| Break attempts: running 24 | 17 held, 4 broke, 3 could not be tried | $5.88 |
| Free hunting, 2 × 40 turns | 2 findings, both reproduced | $1.18 |
| Logins, suite, CI, measure, rewording | all worked | about $2.10 |

The last line includes the three-flow suite. The break writing line includes a few cents spent on
my deliberately broken projects.

### Scan and exploration

- The facts and questions were sensible. The exploration removed what it had created and said
  what it had left alone.
- The scan wrote the development server's address into `config.yml`, with the start command only
  as a comment and no login. Nothing runs logged in until someone writes those by hand.
- While exploring, the job page showed only token counts for minutes at a time.

### The flows it proposed

The flows read well and 8 of 9 passed first time. Three problems:

1. **A wrong failure.** "Add and remove a redirect" checked that a "Deleted" message is shown.
   Checks are judged after the last step, and by then the message had closed. I removed that
   check.
2. **A pass that does not test its own goal.** "Credit a post to a new author" says the admin "is
   warned before deleting an author in use". brace-cms warns only after **Delete** is pressed in
   the first dialog. The flow presses **Cancel** there and has no check for a warning, so it
   passed without ever seeing one.
3. **Little that goes wrong on purpose.** Against the five bugs of the earlier measurement, these
   nine flows would catch **0 of 5**: none types a Hindi or Japanese title, a malformed address,
   a visitor search or a huge page number. I read this from the flows and did not run it, to save
   about $12. The hand-written flows caught 5 of 5, but they were written knowing the bugs.

### Propose from what changed

I committed to the copy the same change as one of the five seeded bugs: slugs lose their vowel
marks. The job is given only the **names** of the changed files (not the diff or the commit
message), and it reads the current code. It noticed that the code contradicted its comment and
tests, and proposed a Hindi and Thai title flow. Run against the real build, that flow **failed
with the bug switched on and passed with it off**.

This is the most promising feature for testing a branch. The change was a blunt one, so a subtle
regression may be harder.

### Break attempts

The 24 attempts were well chosen: double submit, going back, a title of only spaces, markup, no
network, a failing request.

| Outcome | Count | What they were |
|---|---|---|
| Held | 17 | not checked by hand |
| Broke, real bug | 2 | a title of only spaces is saved; offline login shows "500 Internal Error" |
| Broke, wrong | 2 | save offline and save request fails: the app did show "The request failed. Your changes are still here; try again.", but it was gone when checked |
| Could not be tried | 3 | see below |

The three that could not be tried: clearing cookies, which the guide already says its browser
cannot do, yet the writer proposed it; a value longer than the field accepts; and a password with
quotes. In the last one the text seems to have been typed (the screenshot shows the right number
of dots) but the model did not report the step as done. Why is unknown.

The coverage table made it clear what had and had not been tried.

### Free hunting

Both hunts found something the strategy table did not: a redirect that would loop, and a way to
publish a post whose author is deleted. Both reproduced when run as break attempts. At $0.28 and
$0.43 a hunt, this was the best value of the whole test.

## What was found in brace-cms

I reproduced all four outside qa-gard's verdict: 1, 3 and 4 through the app's API, and 2 in a
browser with the server stopped (qa-gard had taken the browser offline instead). None is fixed.
Severity is my judgment.

| # | Finding | How to see it | Severity |
|---|---|---|---|
| 1 | A required text field accepts only spaces | `POST /api/posts` with title `"     "` answers 201; `""` answers "Required". An author's name does the same | Low–Medium |
| 2 | Logging in without a connection replaces the page with "500 Internal Error" | Open `/login`, stop the server, press **Log in** | Low |
| 3 | A post whose author was force-deleted can still be published. Possibly intended | Delete the author with **Delete anyway** (`DELETE …?force=1`), then `POST /api/posts/:id/publish` or bulk **Publish**. The editor's **Publish** refuses it | Low: decide which is meant |
| 4 | A redirect back to its own path is accepted when it adds `#…` or `?…` | From `/y` to `/y#top` is saved, while `/y` to `/y` is refused. `#…` loops; `?…` loops if the site matches redirects without the query | Low–Medium |

## The rest of the product

**Worked as described:** login with a password, with a one-time code, and with a code or link by
email (the example app; brace-cms's own sign-in link with no password saved); pause, resume and
stop; rewording a step that cannot be done; `pnpm suite` with its report and exit codes;
`pnpm measure` with a real login; a suite over MCP; a server killed mid-run (the run is marked
"The server restarted during this job" and no app is left running). The test account's password
is in no report or saved flow that I searched.

**Held up when pushed:** missing or wrong paths, broken YAML, duplicate step ids, an app that is
not running, a start command that fails, ids with `../`, requests without a token, requests the
browser marks as coming from another site, repeated wrong passwords, malformed request bodies,
and hunting on a project marked `production`.

### Problems

**Security**

- With `QA_GARD_AUTH=off`, the server accepts any `Host` header. A web page that points its own
  domain at `127.0.0.1` (DNS rebinding) could read, add and remove projects and **start jobs**,
  which spends API credit. I showed this by sending the headers such a page would send, to a
  server with the demo model. I did not do a real rebinding, and some browsers block pages from
  reaching this machine. `docs/guide/security.md` says a page you visit cannot start a run; that
  holds for requests the browser marks as cross-site, and rebinding avoids the mark. Sign-in is
  on by default. With it on, the same trick might claim the owner account before one exists
  (not tested).

**Cost**

- There is no total per project or per day. A project lists only its newest 50 jobs, and the cost
  of drafting a flow from a goal is shown once and not kept.

**Results you might misread**

- A transient message cannot be confirmed by a check (above). A step can look for it.
- Over MCP, `run_breaks` answers with the first job only. A model can poll `get_breaks`, but
  there is no wait for the whole set, as there is for a suite. The sets of two flows ran at the
  same time on one app and database.
- A job keeps a note and a screenshot per step, but not the browser actions, so why a step gave
  up cannot be seen.
- A flow drafted from a goal wrote a password into a step (a made-up one, for an account the flow
  creates), against qa-gard's own advice to keep passwords out of files.

**Small**

- A new project says "Scanning a repository to create one is not built yet", above a working
  **Scan the repository** button.
- `add_project` accepts a relative path: `.` added the server's own folder.
- A flow file with an error: running it says "has no flow" instead of naming the error, and a
  schema error is shown as raw JSON. In `pnpm suite`, one broken file stops the whole suite.
- Break attempts can be *written* on a `production` project (running them is refused).
- On a phone-sized screen the header and the flow rows do not fit.

## Recommendations

In the order I would do them. The first is first because it is small and a security matter; the
next three are what would make the results trustworthy.

1. **Check the `Host` header.** Accept only this machine's names and `QA_GARD_ORIGIN`. It matters
   more once qa-gard clones repositories and runs their commands.
2. **Let a check rely on what a step saw.** The checker is already shown each step's record, but
   is told to judge the app "as it is at this moment". Let it count a message a step recorded, or
   let a check run right after a step. This addresses both wrong breaks and the wrong failure.
3. **Make proposed flows test what their goal says.** Before saving a draft, require each claim
   in the goal to have a check.
4. **Ask for unhappy paths.** Have exploration propose some flows with bad and unusual input
   (other alphabets, very large values, search), or point users to break testing right after
   accepting a flow.
5. **Show spend.** A total per project and per day, drafting included, and a limit that stops a
   set of jobs.
6. **Fill in `start` and `login` from the scan**, or offer them as a form. It is the one thing a
   new user must hand-write.
7. **Give the hunt a bigger place.** Its two findings cost $0.71.
8. **Record browser actions** in the job, and add a wait for a whole set of break attempts over
   MCP.
9. The small fixes above.

### For flow groups on different branches

- "Propose from what changed" compares with the last scan **or the last such proposal**, not with
  `main`. A second run no longer sees the earlier changes.
- A project has one address, kept in the committed `config.yml`. Today each branch would need its
  own checkout, project and port. Two such projects should run side by side; I did not try it.

## Not covered

- The 10 flows from goals, and 1 of the 2 change-based flows, were not run.
- One app, default models only.
- Stripe, OAuth, passkeys, webhooks, backups and media were not exercised.
- Invited (non-owner) users were not tried. From the code, any signed-in user can add a folder
  and run it; `security.md` says to invite only people you trust with that.

## Files

`proposed/` holds what qa-gard wrote: the facts, goals, questions, the flows and drafts, and the
break attempts (`*.breaks.yml`), including the two findings of the hunts. It does not include
`config.yml`.
