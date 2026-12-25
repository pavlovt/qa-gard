# Security

## Who can reach the server

The server asks people to sign in ([Signing in](sign-in.md)), and listens on `127.0.0.1`
only unless you set `QA_GARD_HOST`. Anyone who is signed in can read every result. What else someone may do is their
[role](sign-in.md#roles): starting runs, which spend your API key and act in the apps you
test, is one permission among them. Give a role only to people you would give that to.

Every answer tells the browser not to show qa-gard in a frame of another page, not to pass
its addresses on to a site a link leads to, and to take a file for what its type says. A
request body over 512 KB is refused. Starting jobs is bounded per person and minute
(`QA_GARD_START_LIMIT`), so a script that went wrong or a token that got out cannot spend
without end; a [spending limit](cost.md#a-spending-limit) bounds each job besides.

### The audit log

Every change made through the API is written down with who made it, when, and from which
address: a line per request in `audit.log` of the data folder, and the sign-ins, failed
ones included. Passwords, tokens and what a request carried are never in it. The file is
turned over at 5 MB, keeping one older file. Whoever manages people reads the latest lines
on **Account**, under **What was changed** (`GET /api/audit`). Behind a proxy, set
`QA_GARD_TRUST_PROXY=true` for the addresses to be those of the people and not the proxy's.

With `QA_GARD_AUTH=off` there is no login: anyone who can reach the server is you. The
server refuses to start that way on any address but this machine's.

The files of the built dashboard are served to anyone who reaches the server, signed in or
not: they hold the pages, not your data, which only `/api` gives out. Keep nothing else in
that folder, and point `QA_GARD_DASHBOARD` only at a build.

A request that changes something is refused when the browser says another site started
it, with or without sign-in, so a page you visit cannot start a run on your machine.

A page can also try to pass for qa-gard's own, by pointing its domain at your machine (DNS
rebinding). So the server answers only under a name it knows: `localhost`, an IP address,
the machine's own name, `QA_GARD_HOST`, the name in `QA_GARD_ORIGIN` and the names in
`QA_GARD_ALLOWED_HOSTS`. Any other `Host`
header is refused before anything is read.

## A repository can make qa-gard run a command

With `start` in `.qa-gard/config.yml`, a run executes `start.command` through a shell, and
with `reset` its `reset.command` too, on the machine qa-gard runs on, with the rights of the user that runs qa-gard. Add only
repositories whose code and config you would run yourself, and read a change to
`config.yml` as you would read a change to a script. This matters in CI too: a pull request
can change the command.

For a [flow group](flow-groups.md) the code comes from a git repository: **preparing and
starting a group runs that code on the qa-gard machine, as the user qa-gard runs as, with no
sandbox.** `setup` and `command` run it, and so does anything they call, such as the install
scripts of packages. Anyone who can push to the branch can run code on that machine. Add only
repositories whose every writer you would trust with it, or run qa-gard on a machine, or as a
user, that holds nothing else. Git itself runs no hooks here and speaks only https and ssh.
It takes the permission to manage git projects to add a git project or a group, or to edit a
group's `config.yml` and app environment, and one to add a folder as a project: both decide
which commands run. See [Roles](sign-in.md#roles).

The command does not get any `ANTHROPIC_*` or `QA_GARD_*` variable, but that is no
sandbox: it gets the rest of the environment, and can read the files that user can read,
qa-gard's data folder and `apps/server/.env` among them.

## A run acts for real

The model clicks, types and submits in the tested app. Point `baseUrl` at a test copy with
test data, never at production.

Break attempts go further: they submit junk, repeat actions and make requests fail on
purpose. The server refuses to start one unless the app is on this machine or
`config.yml` says `environment: test`. See
[Where break attempts may run](break-testing.md#where-break-attempts-may-run).

Exploring the app **logged in** falls under the same rule: outside a test environment the
app is explored as a visitor only. The model is told to change only what it created itself
and to leave the account alone, but nothing enforces that. Give a test account no more
rights than the tests need.

## What the browser may open

- A run may open pages only on the host and port of `baseUrl`, over http or https. This
  holds for a URL the model asks for, for a link it clicks, and for a redirect. Another
  port of the same host is another app, and is not opened. `baseUrl` itself has to be an
  http or https address.
- A run may have up to four tabs. A link that opens a new tab is followed there, and the
  same rule about hosts holds in every tab.
- Service workers are not started in a run's browser. What one answers from its cache does
  not pass the checks above, and a fault of a break attempt would not reach it. An app that
  only works with its service worker cannot be tested as it is.
- Native dialogs (alert, confirm) are dismissed, and the model is told.
- **Uploads** exist only when the repository has a `.qa-gard/files` folder with files in it.
  The model is told the names of those files and can put them into a file field of the app.
  It cannot name another file: not with `..`, not with a whole path, not through a link that
  leads out of the folder, and it never learns where the folder is. Put there only files
  you would hand to the tested app: whatever is in the folder may end up in it.
- The model is not offered: the console, the network log, downloads, or running scripts in
  the page.

Images, scripts and requests that a page of your app makes to other hosts are not blocked,
or apps that use a CDN would not load.

## Every run starts clean

Each run gets a fresh browser profile: no cookies, nothing signed in. Nothing carries over
from one run to the next.

The one exception is yours to switch on: with [`login.keep`](login.md#keeping-a-login-for-a-set-of-runs)
the runs of one set share the session of a role's login. It is held in the memory of the
qa-gard process while the set runs, and never written to disk.

## What the model sees

The text and structure of the pages it visits, and screenshots of them, are sent to the
Claude API under your key. Passwords typed into a password field are shown to the model as
dots, not as text; anything else on a page is sent as it is. Do not test with real
personal data.

A **scan** sends the parts of the repository the model chooses to read: source code,
configuration, documentation. It never reads files that may hold secrets (`.env`, keys,
credential files), dependencies or anything outside the repository; the full list is in
[The app model](app-model.md#the-scan). A secret written into source code is not
recognised, and would be sent: keep secrets out of code. The scan cannot write, run a
command or open a network connection.

## The test inbox

With `login.inbox` in `config.yml`, qa-gard takes the mail of the tested app on a port of
`127.0.0.1` while a job uses the app. Nobody has to prove who they are there, and nothing is
encrypted: only programs on this machine can reach it, and any of them can put a mail in it.
What a mail can do is small. A code from it is typed into the page, and a link is opened only
on the host of `baseUrl`. The model never reads the mail.

Mail is never sent on, and never written to disk. It is kept in memory only while a login
waits for mail to that address, and what goes to any other address is thrown away on
arrival. Do not point an app with real users at it: their mail would be lost.

## Pages can lie to the model

The model is told that page content is data and not instructions, but a page of the tested
app could still try to steer it. The limits above are what hold in that case: it cannot
leave the app, run a script, or upload anything but a file of `.qa-gard/files`.

## Secrets

Your API key and the test accounts of the tested app are never in the repository. Test
accounts are kept in the server's data folder or the environment; their passwords and
TOTP secrets, and the codes and links the app sends them by e-mail, are typed or opened for the
model and never given to it as text, and are taken out of what it reads and of the facts and
flows it writes. A screenshot is a picture
and is not changed: an app that shows a password in plain sight shows it to the model. See
[Secrets](secrets.md) and [Logging in](login.md).
