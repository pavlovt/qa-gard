# Signing in to qa-gard

The server asks who you are. This guide is about the accounts of qa-gard itself. The test
accounts that a run logs in with, in the app you test, are another thing: see
[Logging in](login.md).

## The first account

Open the dashboard on a new server and it asks you to create the admin account: an email
and a password of at least 8 characters. That page works once. After it, the only way in
is an account.

## Roles

Everyone who signs in can read every project, every flow and every result. What someone may
do beyond reading is their **role**: a name for a set of permissions. There are no rights
per project.

| Permission | What it lets someone do |
| --- | --- |
| Manage people | Invite and remove people, give them a role, make roles. |
| Add a project from a folder | Register a folder of the server's machine. Its `config.yml` says which commands qa-gard runs there. |
| Remove a folder project | Forget a project that is a folder, with its run history. Nothing on disk is lost. |
| Manage git projects | Add, update and delete git projects and their [flow groups](flow-groups.md), and edit their `config.yml` and app environment. |
| Manage test accounts | Save and remove the [accounts runs log in with](login.md). |
| Change project settings | Description, spending limit, schedule and notification. |
| Edit flows | Write, accept, reject and delete flows, drafts and break attempts, and answer the scan's questions. |
| Start runs | Everything that starts a job and spends: runs, sets of runs, scans, exploring, hunts, drafting. |

Three roles are built in and stay as they are:

- An **admin** may do everything. The first account is one, and one account always is: the
  last admin cannot be removed or given another role.
- A **member** edits flows, starts runs and may remove a folder project. Adding a project,
  the test accounts, the settings and git projects are not a member's: those decide which
  commands run on the server and what a run may spend.
- A **viewer** reads, and changes and starts nothing.

For anything in between, make a role of your own: on **Account**, under **Roles**, give it a
name and tick its permissions. A custom role can be changed, which holds at once for
everyone who has it, and deleted once nobody has it and no open invite names it.

Nobody gives what they do not have. Whoever manages people can give, change or take away
only a role whose permissions are all among their own, and can make a new-password link only
for such an account. So someone you let manage people cannot make themself an admin.

Before 0.20.0 the two roles were `owner` and `member`. An owner is now an admin. A member
keeps the name, and no longer adds projects or edits test accounts: give those people a
custom role if they should.

## Inviting someone

On **Account**, whoever manages people enters an email, picks a role and presses **Make link**. qa-gard
sends no email: the link is shown once, and you hand it over yourself. It works once, for
7 days. Whoever opens it chooses a password and is signed in. A link that is not used yet
can be taken back.

## Two-factor login

On **Account**, press **Set up two-factor login**, scan the QR code with an authenticator
app, then enter the code it shows and your password. From then on, signing in asks for a
code after the password.

You get 10 backup codes when you turn it on. Each works once in place of a code from the
app. They are shown only then, so keep them.

## A lost password

Whoever manages people opens **Account** and presses **New password link** next to the person. The link
sets a new password and signs that person out everywhere. It is good for one day.

An admin who is locked out, with no other admin to ask, runs this on the machine that has
the data folder:

```sh
pnpm reset-password ana@example.com
```

It prints the path of a link, such as `/invite/…`. Open it at the dashboard's address. If
the phone with the authenticator app is gone too, add `--two-factor-off`.

## How the session is kept

In a cookie named `qa_gard_session` that scripts on the page cannot read (`HttpOnly`), that
is sent only to `/api`, and never with a request that another site starts
(`SameSite=Strict`). It lasts 30 days. On top of the cookie, the server refuses a request
that changes something when the browser says another site started it.

After 5 wrong passwords or codes for one email, signing in is blocked for 15 minutes.

**Account** lists **Where you are signed in**: every browser, and every token. Each says
until when it is good; nothing more is kept about a session. **End it** signs that one out
at once. Whoever manages people can **Sign out everywhere** for someone else, which ends
that person's tokens too (`GET` and `DELETE /api/sessions`, `/api/users/<id>/sessions`).

A program that is not a browser, such as the [MCP server](mcp.md), sends a session's token in
an `Authorization: Bearer` header instead. `pnpm mcp-token <email>` on the server's machine
prints one for an account, good for 90 days (`--days` changes that). Changing the account's
password ends it, with the account's other sessions.

## Without sign-in

For one person on their own machine, sign-in can be turned off:

```sh
QA_GARD_AUTH=off
```

The dashboard then opens with no login, as it did before 0.10.0. The server refuses to
start this way on any address but this machine's. Requests that another site starts are
still refused.

## On a server others can reach

1. Leave `QA_GARD_AUTH` on, and set `QA_GARD_HOST` to the address to listen on, such as
   `0.0.0.0`.
2. Put it behind HTTPS. The cookie is marked `Secure` when the request came over HTTPS,
   also when a proxy says so with `X-Forwarded-Proto: https`.
3. Run `pnpm start`: one process serves the dashboard and `/api` on the same port, so the
   proxy has one address to pass on. If people open it by a name of your
   own, set `QA_GARD_ORIGIN` to that address, such as `https://qa.example.com`: the server
   refuses a name it does not know, and it is also needed when a proxy changes the `Host`
   header. When the proxy puts another name there, such as a container's `qa-gard`, add that
   one to `QA_GARD_ALLOWED_HOSTS`.
4. Create the admin account right away: until it exists, the first visitor can.

Read [Security](security.md) first. A run acts for real, with your API key.
