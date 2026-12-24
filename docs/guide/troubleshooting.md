# Troubleshooting

**The dashboard says "Demo mode".** The server has no `ANTHROPIC_API_KEY`. Set it in the
environment or in `apps/server/.env` and restart the server.

**A job ends as an error with "The app did not answer at …".** Nothing listens at the
`baseUrl` of the project's `config.yml`. Start the app, or correct the address.

**A job ends as an error with "Executable doesn't exist".** Chromium for Playwright is not
installed. Run `pnpm --filter @qa-gard/browser exec playwright install chromium`.

**A job ends as an error with "The server restarted during this job".** The server stopped
or restarted while the job ran, and its browser is gone. Run the flow again. In
development, saving a server file restarts it.

**A job ends as an error that mentions authentication or a 401.** The API key is wrong or
has been revoked.

**A step failed with "The model did not finish the step within its turns".** The model
used all 25 answers it gets for one step. The step is probably several actions in one:
split it.

**A check did not pass, and the evidence says the model could not tell.** That is by
design: doubt is not a pass. Make the check decidable (see [Flows](flows.md#writing-checks)).

**A step says a page was blocked.** The model tried to leave the host of `baseUrl`. If your
app really spans two hosts, that is not supported yet.

**A flow is missing from the project page.** Its file could not be read; the page lists
the file with the reason, usually a missing field or an `id` with capitals or spaces.

**`pnpm measure` says something already answers at the base URL.** Every measured run
starts the app itself, clean. End the copy you started by hand.

**Scan and Explore are greyed out.** They need a model: see "Demo mode" above. Explore also
needs a `config.yml`, so that it knows where the app answers.

**A scan ends with "The model did not finish the scan within its turns".** The model gets
40 answers for a scan and used them all without saving, usually in a very large
repository. Nothing was written. Run it again.

**The scan asks something the repository answers.** Answer it once: an answer is kept
across scans and the question is not asked again.

**The app model or the questions are not shown, with a message about a field.** The file
was edited by hand into something that cannot be read. The message names the field.

**"Add to the suite" and "Accept" are off for a draft.** One of its checks is still a
guess. Open the draft and confirm or reword it: see
[Where a check comes from](authoring.md#where-a-check-comes-from).

**A try is paused and nothing happens.** A step could not be done, and the run waits for
you: reword the step on the job's page, try it again as it is, or stop.

**"There is nothing to compare with" on "Propose from what changed".** The repository is
not under git, or it was scanned before it was. Scan it again.

## A flow is marked Unstable

As it is now, the flow passed and failed by turns, so one run of it says little. Open two runs
that disagree (the squares under the flow) and compare what each step did and what each check
saw. The usual reasons, most frequent first:

- **The data was not the same.** An earlier run left something behind. Give the project a
  [`reset` command](configuration.md#resetting-the-test-data), or make the flow use values of
  its own.
- **A check is worded loosely**, so that two honest readers decide it differently: "the list
  looks right". Say the one fact that must be true, with the exact words or numbers.
- **A step leaves room**: "add a product" adds a different one each time. Name it.
- **The app does not always do the same**: a race, a timeout, an order that is not fixed. Then
  the flow has found a bug.

After a change to the flow its earlier runs no longer count. **Run 3 times** on the project
page, or `repeat_flow` over MCP, shows whether it now agrees with itself.

## "The reset command (…) failed", or "did not end within … seconds"

The [`reset` command](configuration.md#resetting-the-test-data) of `config.yml` ended with
another code than 0, or took longer than its `timeout`. Nothing was run. The message has the
last lines the command wrote. Run the command by hand in the repository's folder: it must work
there with the app in the state qa-gard has it in, stopped unless the config says
`afterStart: true`.

## "config.yml has a reset command … not marked as a test environment"

A reset wipes data, so it runs only against a test environment: an app on this machine, or
one whose `config.yml` says `environment: test`. Say that if it is true, or take `reset` out.

## "Break attempts run only against a test environment"

The `baseUrl` is not on this machine, and `config.yml` does not say `environment: test`.
If the app is a test copy with test data, add that line. If it is not, do not run break
attempts against it. See
[Where break attempts may run](break-testing.md#where-break-attempts-may-run).

## A break attempt says "could not be tried"

The run stopped at a step, before any check: the attack was not carried out, so there is
no verdict on the app. Open the job to see which step, then reword it in
`.qa-gard/flows/<flow>.breaks.yml`, or remove the attempt. If the app refusing that step
is the right outcome, mark the step with `mayRefuse: true`.

## A run fails on "No uncaught error" or "No server error"

These are the generic checks: the browser saw an error the page did not catch, or a
request answered with a status of 500 or more, at some point in the run. The evidence
names them. They fail a run even when every check you wrote passes, because a user would
have met the same error.

## "There is no test account for the role …"

The flow's `role` is one that `config.yml` logs in for, and no account was given for it.
Add it under **Test accounts** on the project's page, or set
`QA_GARD_ACCOUNT_<ROLE>_USERNAME` and `_PASSWORD` in the server's environment. See
[Logging in](login.md).

## A run ends with "Logging in as … did not work"

The login was tried and the app did not let the account in. The reason is what the app
said. Check the user name and the password by logging in yourself. If the app asked for a
one-time code: check that the TOTP secret is the base32 key of that account, and that the
clock of this machine is right, because a code depends on the time. If the login form is
unusual, describe it in `login.hint` in `config.yml`.

## No e-mail came, or no code or link was found in it

This is in the reason of a login that did not work, for a project with
[`login.inbox`](login.md#codes-and-links-by-e-mail).

- **No e-mail came.** Check the app's mail settings: host `127.0.0.1`, the port of
  `login.inbox`, no encryption. The app must run on the same machine. Then check that the
  account exists in the app under the address of the test account: many apps say "we have sent
  you a code" either way.
- **No sign-in link to the app was found.** The link must lead to the host and port of
  `baseUrl`. Correct the app's setting for its public address, or `baseUrl`: `localhost` and
  `127.0.0.1` are not the same.
- **No code was found.** The mail has none that looks like one: see
  [what is recognised](login.md#codes-and-links-by-e-mail).

## "The test inbox cannot listen on port …: another program uses it"

Something else has the port of `login.inbox`: another mail catcher, or a second qa-gard (the
server and `pnpm suite` at the same time). End it, or choose another port in `config.yml` and in
the app's mail settings.

## A job stays at logging in, before its first step

With `login.inbox`, two logins with one address take turns. The other job may be paused in the
middle of its login: resume or stop it.

## "The test account for the role … has no password"

An account without a password can log in only with a code or a link by e-mail. That needs
`login.inbox` in `config.yml`, and an address: the user name, or **E-mail address** of the
account.

## The dashboard asks me to sign in, and it did not before

Since 0.10.0 the server has sign-in. Create the admin account on the first page, or set
`QA_GARD_AUTH=off` in `apps/server/.env` and restart the server to work without a login on
your own machine. See [Signing in](sign-in.md).

## I cannot sign in

After 5 wrong passwords or codes, signing in with that email is blocked for 15 minutes. If
the password is lost, whoever manages people makes a link for a new one on **Account**; an admin with
nobody to ask runs `pnpm reset-password <email>` on the server
([Signing in](sign-in.md#a-lost-password)).

## "This server does not answer to the name …"

The address was opened under a name qa-gard does not know. Set `QA_GARD_ORIGIN` to the
address people use, such as `https://qa.example.com`, and restart the server. A proxy or
another container may send a name of its own in the `Host` header: add it to
`QA_GARD_ALLOWED_HOSTS`. `localhost`,
an IP address and the machine's own name need no setting.

## "The request came from another site and was refused"

The server refuses a request that changes something unless it comes from the dashboard's
own pages. Behind a proxy that changes the `Host` header, set `QA_GARD_ORIGIN` to the
address you open the dashboard at.
