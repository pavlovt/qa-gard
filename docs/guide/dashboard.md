# The dashboard

## Projects

The list of repositories qa-gard tests. Add one by the full path of its folder on the
machine the server runs on, or by the address of a git repository; each takes a permission of its own ([Roles](sign-in.md#roles)). Removing a
project forgets it and its run history; the repository is not touched. The table of
[flow groups](flow-groups.md) is above the list: each with its branch, state, last result,
what it spent, and **Start**, **Pause**, **Resume**, **Stop** and, for who manages git projects, **Delete**.

## A project

- **Tested at** is the `baseUrl` of its [`config.yml`](configuration.md).
- **App model** is what qa-gard knows about the app, with **Scan the repository** and
  **Explore the running app**; **Questions** appear when there are any. See
  [The app model](app-model.md).
- **Look for bugs**, beside them, hunts through the whole app with no flow to start from, as
  a visitor or as the role chosen beside it. What it finds becomes drafts. See
  [Looking for bugs in the whole app](break-testing.md#looking-for-bugs-in-the-whole-app).
- **Runs by itself**, for who may change project settings, has the schedule that starts the suite and the address
  that is told when a set did not pass. See [Running by itself](automation.md).
- **Goals** are what the app's users come to do, each covered by a flow or not, with
  **Propose flows**. **Drafts** are flows that are not in the suite yet. See
  [Writing flows in the dashboard](authoring.md).
- **Flows** are the files in `.qa-gard/flows`, read again each time the page loads. A file
  that cannot be read is listed with what is wrong in it. **New flow** and **Edit** open
  the editor; **Run** starts a job; **Break testing** opens the flow's break attempts,
  their coverage and free exploration. See [Break testing](break-testing.md). Each flow shows
  how its last run ended, with a link to that run.
- **Run all** runs every flow of the suite, one after the other, because they share the app
  and its data. The page stays and follows: how many are done, then how many passed. A flow
  whose test account is missing is not run, and the page says why. The button is off while
  any job of the project is running. One set of runs at a time works on an app, the suite or
  the break attempts on a flow, since two would spoil each other's data.
- **The small squares under a flow** are its last ten runs, the oldest first: filled for
  passed, red for failed, pale red for an error, grey for stopped. A round one ran on a phone,
  and a faded one ran before the flow was last changed. Each links to its run.
- **Run 3 times** runs the flow three times, one after the other, with nothing changed in
  between. It is a set of runs like **Run all**, with the same spending limit.
- **Unstable** marks a flow that, as it is now and on one screen, passed and failed by turns:
  the runs of its last *Run 3 times* disagreed, or its verdict changed back and forth over its
  last runs. One change is not enough: that is a bug that came or went. See
  [A flow is marked Unstable](troubleshooting.md#a-flow-is-marked-unstable).
- **Screen**, beside **Run all**, is the screen that **Run** and **Run all** use: a desktop, a
  phone, or one after the other. See [Screens](screens.md).
- **The latest set of runs** is shown under the flows, with what it has spent, also to a page
  opened later. **Pause** holds the run that is going after its current step and starts no
  next one; **Resume** goes on; **Stop** ends the set, as stopping its running job does too.
  A paused set keeps the app until it is resumed or stopped. A set does not go on by itself
  after a restart of the server: it is shown as interrupted.
- **Spending limit for a set of runs**: what such a set may spend, in US dollars. The
  field is shown to who may change project settings. See [Cost](cost.md#a-spending-limit).
- **Test accounts** appear when `config.yml` has roles that log in: one form per role. The
  forms are shown to who may manage test accounts; everyone sees which roles have one.
  See [Logging in](login.md).
- **Spend** is what the project's calls to a model cost, in all, today and by day, drafting
  included, at list prices.
- **Latest jobs** are the last fifty, newest first, each with the executor that ran it.

## A job

The page follows the job live.

- **Steps** show ○ waiting, … running, ✓ done, ✗ could not be done or, in a break
  attempt, ⊘ refused by the app, with the model's
  note and a screenshot of the page after the step.
- **Checks** show ✓ or ✗ with the evidence and a screenshot. Click a screenshot for the
  full picture. After the flow's checks come its `never` rules, marked **Never**, and the
  four generic checks, marked **Always**.
- **Cost** is what the job has cost so far at list prices, with the tokens per model and
  how many of them came from the prompt cache. See [Cost](cost.md).
- **Events** is the raw record, in order, with each thing the model did in the browser: what
  to read when a step gave up.

### Pause, resume, stop

- **Pause** takes effect when the step that is running has finished. The browser stays
  open, and the screenshots show where it is.
- **Resume** goes on with the next step.
- **Stop** ends the job at once and closes the browser. A stopped job cannot be resumed.

If the server restarts during a job, the job ends as an error: its browser is gone. Run
the flow again.

## Theme and language

The header has a theme switch: system (the default), light or dark. The choice is kept in
your browser.

The dashboard's own words are in message files, one per language. English is the only
one so far; the language switch in the header lists what there is. What the model
writes (notes and evidence) is in the project's [`language`](configuration.md).

## Demo mode

A bar at the top says so when the server has no Claude API key. Demo runs open no browser,
only wait on each step, and report every check as not passed, so a demo result can never
be mistaken for a real one.

## Account

Your email in the header opens **Account**: two-factor login for yourself, and the people
who can sign in, and the roles. Whoever manages people invites someone with a link, gives
people a role, makes a link for a new password, removes people and makes roles. See [Signing in](sign-in.md). The page says so when sign-in is off.
