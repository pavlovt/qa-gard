# Secrets

## What is a secret here

- Your Claude API key.
- The passwords of test accounts in the tested app, and their TOTP secrets.
- The codes and sign-in links the app sends those accounts by e-mail.
- What a [flow group](flow-groups.md)'s app needs and is not in git: its app environment.

## Where each one goes

| Secret | Where | Never |
|---|---|---|
| Claude API key | The `ANTHROPIC_API_KEY` environment variable, or `apps/server/.env` (git ignores it) | In `.qa-gard`, in a flow, in the dashboard |
| Test accounts: user name, password, TOTP secret | **Test accounts** on the project's page (kept in the server's data folder), or `QA_GARD_ACCOUNT_<ROLE>_…` in the environment | In `.qa-gard/config.yml` or a flow file, which are committed |
| App environment of a git project | On the project's page, by who manages git projects (kept in the server's data folder) | In the repository or its address |
| Codes and links by e-mail | The memory of the [test inbox](login.md#codes-and-links-by-e-mail), during one login | On disk, in an event, a flow or a report |

## App environment

The variables are kept as plain text in the server's SQLite file, like the accounts below. The
server gives out only their names. The setup and the app of every group of the project get
them, so the repository's code can read them. Use values made for testing.

## Test accounts

A flow that needs a logged-in user says `role: admin`, and qa-gard logs in before the
first step with the account you gave that role. See [Logging in](login.md) for how.

- Use accounts made for testing, in a test copy of the app, with data nobody would miss.
  Never your own account, and never a password that works anywhere else.
- The password and the TOTP secret are not given to the model. They are typed into the
  page for it, and removed from the page text it reads afterwards. The same goes for a code
  or a link that came by e-mail.
- They are not written to a flow, an event, a note or a report.
- A saved account is not sent back to the dashboard. The form shows the user name and the
  e-mail address, and whether there is a password and a TOTP secret, not what they are.

### Where saved accounts are

In the server's SQLite file, in the folder `QA_GARD_DATA` (by default `.qa-gard-data` in
your home folder), as plain text. That folder is outside every repository. Anyone who can
read your files can read it, so treat that folder as you treat the file with your API
key, and do not copy it to a shared place.

A TOTP secret is as good as the second factor itself: with it, anyone can make the codes.
That is one more reason for the account to be a throwaway in a test copy.

### Still never in a step

A step is plain text in a committed file, sent to the model and kept in the run history.
Do not write a password in one. If a flow has to log in as a second user in the middle,
that is not supported yet: use a local copy of the app whose seeded accounts are already
in its own repository.

See also [Security](security.md).
