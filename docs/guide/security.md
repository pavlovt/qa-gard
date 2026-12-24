# Security

## The server has no login

It listens on `127.0.0.1` only. Anyone who can reach it can start runs and read every
result, so do not put it behind a proxy or bind it to another address.

## A run acts for real

The model clicks, types and submits in the tested app. Point `baseUrl` at a test copy with
test data, never at production.

Break attempts go further: they submit junk, repeat actions and make requests fail on
purpose. The server refuses to start one unless the app is on this machine or
`config.yml` says `environment: test`. See
[Where break attempts may run](break-testing.md#where-break-attempts-may-run).

## What the browser may open

- A run may open pages only on the host and port of `baseUrl`, over http or https. This
  holds for a URL the model asks for, for a link it clicks, and for a redirect.
- A link that would open a new tab opens in the same one.
- Native dialogs (alert, confirm) are dismissed, and the model is told.
- The model is not offered: more tabs, file uploads, the console, the network log, or
  running scripts in the page.

Images, scripts and requests that a page of your app makes to other hosts are not blocked,
or apps that use a CDN would not load.

## Every run starts clean

Each run gets a fresh browser profile: no cookies, nothing signed in. Nothing carries over
from one run to the next.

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

## Pages can lie to the model

The model is told that page content is data and not instructions, but a page of the tested
app could still try to steer it. The limits above are what hold in that case: it cannot
leave the app, upload a file or run a script.

## Secrets

Your API key and the test accounts of the tested app are never in the repository. Test
accounts are kept in the server's data folder or the environment; their passwords and
TOTP secrets are typed into the page for the model and never given to it. See
[Secrets](secrets.md) and [Logging in](login.md).
