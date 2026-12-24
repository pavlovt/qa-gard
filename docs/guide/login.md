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

A flow whose `role` is not in the list is not logged in: the role is told to the model and
nothing more, as before. Use that for `visitor`.

## 2. Give each role a test account

On the project's page, **Test accounts** has a form per role: user name, password and,
when the account logs in with a one-time code, its **TOTP secret**. That is the base32
text behind the QR code you scan into an authenticator app, usually shown as "enter this
key by hand".

Accounts are kept in the server's data folder (`QA_GARD_DATA`), beside the run history. A
saved password or secret is never sent back to the dashboard: the form shows only that
there is one.

Or set them in the server's environment, which is how CI does it. For the role `staff`:

```sh
QA_GARD_ACCOUNT_STAFF_USERNAME=...
QA_GARD_ACCOUNT_STAFF_PASSWORD=...
QA_GARD_ACCOUNT_STAFF_TOTP=...      # only if the account has a one-time code
```

The role's name is put in capitals, and anything that is not a letter or a digit becomes
`_`: `shop-admin` is `QA_GARD_ACCOUNT_SHOP_ADMIN_USERNAME`. An account saved in the
dashboard wins over the environment.

Use accounts made for testing, in a test copy of the app. See [Secrets](secrets.md).

## What happens in a run

Before the first step, the browser opens the login page and the model fills the form:

- It is told the user name and types it.
- For the password it clicks the field and asks for the password to be typed. qa-gard
  types it into the focused field, and only if that is a password field. The model is not
  given the password.
- If the app asks for a one-time code, the same happens with the code of that moment,
  worked out from the TOTP secret. A code with less than four seconds left is not used:
  the next one is waited for.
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
- Screenshots are pictures and are not changed. A password field shows dots. A one-time
  code is visible in its field in a screenshot, and is useless thirty seconds later.
- Neither the password nor the TOTP secret is written to an event, a note or a flow.

## What it does not do yet

- A login that ends in the middle of a walk or a run is not renewed.
- Every run logs in again. A login is not kept between runs.
- Codes by e-mail or SMS, passkeys and single sign-on with an outside provider are not
  supported. For those, use a test copy of the app with that step switched off.
- An app that locks an account after wrong codes can lock the test account if the TOTP
  secret is wrong. Check the first run by eye.

The repository has an app to try this on: `examples/login`.
