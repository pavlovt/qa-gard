# Secrets

## What is a secret here

- Your Claude API key.
- The passwords of test accounts in the tested app, and their TOTP secrets.

## Where each one goes

| Secret | Where | Never |
|---|---|---|
| Claude API key | The `ANTHROPIC_API_KEY` environment variable, or `apps/server/.env` (git ignores it) | In `.qa-gard`, in a flow, in the dashboard |
| Test account passwords | Not supported yet: see below | In `.qa-gard/config.yml` or a flow file, which are committed |
| TOTP secrets | Not supported yet | Anywhere in the repository |

## Logging in, today

qa-gard does not log in for you yet. A flow that needs a logged-in user has to do it in a
step, and a step is plain text in a committed file. So until test accounts are supported:

- Test flows that need a login only against a local copy of the app whose accounts are
  throwaway and seeded, the kind whose password is already in the repository's seed data.
- Never write a real password, or a password that also works anywhere else, in a step.

What the model types into a password field is shown to it afterwards as dots, but the step
text that told it what to type is sent to the model, kept in the run history, and shown in
the dashboard.

## What is planned

Test accounts per role, kept outside the repository beside the run history, with TOTP
codes made at the moment of login. A flow will then say only `role: admin`, and no
password will appear in a flow, an event or a screenshot note.

See also [Security](security.md).
