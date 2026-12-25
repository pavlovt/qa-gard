# Logging in

A flow can start logged in. It says who the user is with `role`, the project says which
roles log in, and the account of each role is kept where secrets belong: outside the
repository.

```yaml flow
id: save-note
title: Save a staff note
goal: A member of staff leaves a note for the others
role: staff
steps:
  - id: open-notes
    do: Open /notes
  - id: save
    do: Type "Order more oat milk" into the Note field and press Save
checks:
  - id: listed
    expect: '"Order more oat milk" is in the list of notes'
```

No step logs in, and no password is in the file.

## 1. Say which roles log in

In `.qa-gard/config.yml`:

```yaml config
baseUrl: http://localhost:4401
login:
  url: /login
  roles: [staff]
  hint: Choose the Staff tab before typing.
```

| Field | Required | What it is |
|---|---|---|
| `url` | no | The login page, as a path of the app or a whole address. `/login` by default. |
| `roles` | yes | The roles that log in. A flow with one of them starts logged in. |
| `hint` | no | What is particular about logging in to this app, in a sentence. |
| `inbox` | no | `port`: a test inbox for the codes and links the app sends by e-mail. See [Codes and links by e-mail](#codes-and-links-by-e-mail). |

A flow whose `role` is not in the list is not logged in: the role is told to the model and
nothing more, as before. Use that for `visitor`.

## 2. Give each role a test account

On the project's page, **Test accounts** has a form per role: user name, password and,
when the account logs in with a one-time code, its **TOTP secret**. That is the base32
text behind the QR code you scan into an authenticator app, usually shown as "enter this
key by hand". The whole `otpauth://totp/...` link of the QR code works too, and is needed
when the app does not use the usual six digits, thirty seconds and SHA-1: the link says so.

Accounts are kept in the server's data folder (`QA_GARD_DATA`), beside the run history. A
saved password or secret is never sent back to the dashboard: the form shows only that
there is one.

Or set them in the server's environment, which is how CI does it. For the role `staff`:

```sh
QA_GARD_ACCOUNT_STAFF_USERNAME=...
QA_GARD_ACCOUNT_STAFF_PASSWORD=...
QA_GARD_ACCOUNT_STAFF_TOTP=...      # only if the account has a one-time code
QA_GARD_ACCOUNT_STAFF_EMAIL=...     # only with a test inbox, when the user name is not an address
```

The role's name is put in capitals, and anything that is not a letter or a digit becomes
`_`: `shop-admin` is `QA_GARD_ACCOUNT_SHOP_ADMIN_USERNAME`. An account saved in the
dashboard wins over the environment.

Use accounts made for testing, in a test copy of the app. See [Secrets](secrets.md).

## Codes and links by e-mail

Some apps send a code or a sign-in link by e-mail. For those, qa-gard is the mail server: it
takes the app's mail on a port of this machine, and uses what is in it to log in.

```yaml config
baseUrl: http://localhost:3000
login:
  url: /login
  roles: [staff]
  inbox:
    port: 4425
```

Then point the app at it, in the mail settings of its test environment:

| Setting | Value |
|---|---|
| Host | `127.0.0.1` |
| Port | the `port` above |
| Encryption | none: no TLS and no STARTTLS |
| User and password | none. If the app insists on them, anything is accepted. |

In an app that reads its settings from the environment that is often `SMTP_HOST=127.0.0.1`
and `SMTP_PORT=4425`. In brace-cms it is in the
config, beside the option for sign-in links:

```ts
url: 'http://localhost:3000',
email: { from: 'cms@example.com', smtp: { host: '127.0.0.1', port: 4425 } },
auth: { magicLinks: true },
```

- **The app has to run on the same machine** as qa-gard. The inbox cannot be reached from
  another one. From a container, `127.0.0.1` is the container itself.
- **The links must lead to the host and port of `baseUrl`.** Apps take that from a setting
  for their public address. `localhost` and `127.0.0.1` are not the same host here.
- **The account needs an address.** When its user name is one, that is it. Otherwise fill in
  **E-mail address** under **Test accounts**. The address does not have to exist: the mail
  goes nowhere else, so use one like `staff@example.test`.
- **The password may be left out** for an account that logs in with a code or a link only. To
  take a saved password away, remove the account and save it again without one.

The inbox listens while a job uses the app in a browser, and during `pnpm suite`. Outside
that time nothing listens on the port, and the app cannot send mail to it. Jobs at the same
time share it, but the server and a `pnpm suite` beside it cannot: give one another port.

What counts is only mail to the account's address that arrives after this login began. Two
logins with one address take turns, because nothing in a mail says who asked for it: the
second job waits until the first is logged in. Give roles addresses of their own.

A code is found in the subject or the text: 4 to 10 digits, also in groups like `482 913`, or
capitals and digits like `K7QX-29BD`, near a word like "code" or on a line of its own. A link is
found when it carries a token.

## What happens in a run

Before the first step, the browser opens the login page and the model fills the form:

- It is told the user name and types it.
- For the password it clicks the field and asks for the password to be typed. qa-gard
  types it into the focused field, and only if that is a password field. The model is not
  given the password.
- If the app asks for a one-time code, the same happens with the code of that moment,
  worked out from the TOTP secret. A code with less than four seconds left is not used:
  the next one is waited for.
- With a test inbox, it can also ask for the code from the e-mail to be typed, or for the link
  in it to be opened. qa-gard waits up to 30 seconds for the mail each time. The model never
  reads the mail, and a code or a link is used once.
- It reports whether the app shows that it is logged in.

The job's events then say "Logged in as staff (the user name)", and the steps run in that
browser. If the login does not work, the run ends as an **error** with what the app said,
before any step: a flow is not failed for a login that did not happen.

A run of a flow that needs an account is refused when there is none, with the role named.

[Free exploration](break-testing.md#free-exploration) around a flow with such a role logs in
the same way before it starts. [Exploring the running app](app-model.md#behind-the-login)
walks it once as a visitor and once more for every role that has an account, in a test
environment only.

### What the model can and cannot see

- The password is typed only into a password field, which the model sees as dots.
- Whatever was typed for it is also removed from every page text the model reads for the
  rest of the run, in case the app shows it back: from the text, the title and the address.
  The TOTP secret is removed too. While exploring, this holds for the accounts of all the
  roles, and for the facts, flows and findings the model writes.
- A password that is an ordinary word, like `admin`, is removed wherever that word stands,
  which leaves holes in what the model reads. Give test accounts a password of their own.
- The codes and links of the mail are removed in the same way, the token of a link also where it
  stands alone. The field a code was typed into is read to the model as dots.
- Screenshots are pictures and are not changed. A password field shows dots. A one-time
  code is visible in its field in a screenshot; it is useless thirty seconds later, or once it
  is used.
- Neither the password, the TOTP secret nor a code or link is written to an event, a note or
  a flow.

## Keeping a login for a set of runs

Every run logs in anew, in a fresh browser. For an app that limits how many codes or links
it mails to one address, that is too many logins: the runs after the limit are refused.
With `keep`, a role logs in once in a set of runs:

```yaml
login:
  roles: [staff]
  keep: true
```

- It holds within **one set**: Run all, Run 3 times, all break attempts on a flow, one
  `pnpm suite`. The first run of a role on a screen logs in. The runs after it start with
  the cookies and the local storage that browser had once it was logged in, and the model only
  looks whether the app still shows the account as logged in. That look is one short call to
  the model in place of the whole login.
- **When the session is gone**, because a flow logged out, a break attempt ended it, or the
  [reset command](configuration.md#resetting-the-test-data) emptied the sessions, the run logs
  in as usual and leaves the new session for the next.
- A run on its own (**Run**, a try of a draft, one break attempt) always logs in anew.
- The session is held in memory for as long as the set runs, and is never written to disk.
- What it costs you: the runs of a set are no longer strangers to each other. What one run
  left in the browser's storage (a dismissed banner, a chosen language, a cart the app keeps
  in local storage) is there for the next. Leave `keep` out when your flows must each start
  as a first visit.

## What it does not do yet

- A login that ends in the middle of a walk or a run is not renewed.
- A one-time code is never typed twice: when a second code is asked for within the same
  thirty seconds, the run waits for the next one.
- Without [`keep`](#keeping-a-login-for-a-set-of-runs) every run logs in again. An app that
  limits how many mails it sends to one address (brace-cms: 5 links an hour) refuses the runs
  after that: set `keep`, raise the limit in the test copy, or use a password where there is
  one.
- Codes by SMS, passkeys and single sign-on with an outside provider are not supported. For
  those, use a test copy of the app with that step switched off.
- The inbox takes mail over plain SMTP only: not from an app that sends through a provider's
  web API, or that insists on encryption.
- An app that locks an account after wrong codes can lock the test account if the TOTP
  secret is wrong. Check the first run by eye.

The repository has an app to try this on: `examples/login`. With `--mail 4425` it logs in with
a code or a link by e-mail.
