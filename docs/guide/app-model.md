# The app model

A tester who knows the app tests it better than one who sees it for the first time. The
app model is what qa-gard knows about your app before it opens it: how to start it, its
pages, the kinds of user, how they log in, the forms and the data. It is built in three
passes, each started from the project's page in the dashboard, and each a job you can
follow, pause and stop.

| Pass | What it does | What it writes |
| --- | --- | --- |
| **Scan the repository** | A model reads the code and records what a tester needs | `.qa-gard/knowledge/app.yml`, `.qa-gard/questions.yml` |
| **Answer the questions** | You fill in what the code does not say | the answer, and a fact from it |
| **Explore the running app** | A model walks the app in a browser, as a visitor and logged in, corrects the facts and proposes flows | `app.yml`, `.qa-gard/drafts/*.yml` |

Everything is a file in your repository: read it, edit it, review it, commit it.

## Facts

A fact is one sentence a tester can act on. Every fact says where it came from, so you
can check it:

```yaml model
facts:
  - id: login-form
    topic: login
    fact: Users log in at /login with an email and a password.
    source: file:src/routes/login/+page.svelte
  - id: answer-test-accounts
    topic: login
    fact: Which accounts may tests use? The seeded admin, described in docs/seed.md.
    source: answer:test-accounts
  - id: login-error
    topic: forms
    fact: A wrong password shows "Wrong email or password" above the form.
    source: browser:/login
```

| Field | Meaning |
| --- | --- |
| `id` | Lower-case letters, digits and hyphens. Unique in the file. |
| `topic` | `start`, `routes`, `roles`, `login`, `forms`, `data`, `tests` or `other`. |
| `fact` | The sentence. |
| `source` | `file:<path>` (the scan read it there), `answer:<question id>` (a person said so) `browser:<path>` (a visitor saw it in the running app) or `browser:<path> as <role>` (seen logged in). |

The facts are given to the model in every run, with one rule: when the app differs from
a fact, the model trusts what it sees. A wrong fact costs a detour, not a wrong verdict.

You may edit `app.yml` by hand. A new scan replaces the facts that came from files and
keeps the ones that came from an answer; to keep a fact of your own across scans, give it
an `answer:` source.

## The scan

**Scan the repository** starts a job that uses the `scan` model of your
[configuration](configuration.md). The model has three tools, all read-only: list the
files of a folder, read lines of a file, search for a pattern. The job page shows each
file as it is read.

What the scan cannot see:

- anything outside the repository's folder, also through a link that leads out of it;
- dependencies, build output and version control (`node_modules`, `dist`, `.git`…), and
  the folders tools keep keys in (`.ssh`, `.aws`, `.kube`, `.gnupg`);
- **files that may hold secrets**: `.env`, `.env.*` and `*.env` (but `.env.example` is
  read), `.envrc`, keys and certificates (`.pem`, `.key`, `id_rsa`…), `.npmrc`, `.netrc`,
  `.pypirc`, `.pgpass`, `.htpasswd`, Terraform variables and state, `kubeconfig`,
  `credentials`, and data files with `secret` or `credential` in their name.

A search that takes longer than two seconds is cut off: a pattern can be written so that
matching it never ends.

What it reads is sent to the model provider, as with any coding assistant. See
[Security](security.md).

If the project has no `config.yml` and the scan finds the address the app answers on, it
writes a first `config.yml`. Check every line of it: the scan read the repository, it did not
run the app.

- `baseUrl`, and `login` with the login page, the roles and a hint, as far as the repository
  says. These only describe the app. The accounts are never in the file: give each role one
  on the project page, see [Logging in](login.md).
- `start` and `reset`, with the commands the scan found, **switched off**: each line starts
  with `#`. Read the command, then take the `#` off to have qa-gard
  [start the app](configuration.md#starting-the-app) or
  [reset its data](configuration.md#resetting-the-test-data). They are off because qa-gard
  would run them on this machine, and the scan took them from files that anyone who can
  change the repository wrote.

A config that exists is never changed by a scan.

A scan of a small app costs a few cents; a large repository costs more, because the model
reads more. The job page shows the cost as it grows.

## Questions

What the scan could not find out, and a tester needs, becomes a question, with the reason
it matters:

```yaml questions
questions:
  - id: test-accounts
    topic: login
    question: Which accounts may tests use?
    why: Flows that need a logged-in user need an account that is safe to use.
    answer: The seeded admin, described in docs/seed.md.
```

Answer in the dashboard, or add `answer:` in the file. An answer survives the next scan
and becomes a fact. **Do not put a password in an answer**: the file is committed, and
the answer is sent to the model. Say where the account is defined instead; see
[Secrets](secrets.md).

## Exploring the running app

**Explore the running app** needs the app to be running at the `baseUrl`, and uses the
`steps` model. The model first opens the app in a fresh browser as a visitor and:

- checks the facts it can check, and replaces a wrong one with what it saw
  (the source becomes `browser:<path>`); a fact from your answer is never replaced;
- records what only the running app shows;
- proposes a first set of flows, each one it walked through itself.

It is told not to delete anything and not to submit forms that pay, order or send
something to a real person, and it cannot leave the app's own host. Still: explore a test
environment, not production.

### Behind the login

After the visitor's walk there is one more for each role under `login` in `config.yml` that
has a [test account](login.md). Each has a fresh browser that is logged in first, and a
budget of its own, so an exploration with two roles costs about three times one without.

- A flow proposed in a role's walk has that `role`, so it runs logged in.
- A fact seen by a role has it in its source: `browser:/notes as staff`. A walk does not
  replace what another one saw: when a page differs for staff, there are two facts. A fact
  the scan read in the code is replaced by a role's walk only when the model says it is
  wrong for visitors too.
- The model is told to change only what it created itself, not to touch the account's
  profile, password or two-factor settings, and not to log out. That is an instruction, not
  a lock: what the account may do, the model can do.

So these walks run only against a test environment, by the same rule as
[break attempts](break-testing.md#where-break-attempts-may-run). Elsewhere the app is
explored as a visitor only.

The job's events say which roles were left out, and why: no account, not a test
environment, or a login that did not work. The other walks still run, and what they found
is kept.

## Proposed flows

A flow the exploration proposes becomes a **draft**: it is listed on the project's page,
opened in the editor, tried, and then added to the suite or rejected. Nothing proposed is
ever run with the suite before you accept it. See
[Writing flows in the dashboard](authoring.md).

Read a proposal before you accept it. The model proposes what can be done in the app as
it is today; whether that is what the app *should* do is yours to say, and the checks are
where you say it.
