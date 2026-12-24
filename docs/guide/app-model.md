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
| **Explore the running app** | A model walks the app in a browser, corrects the facts and proposes flows | `app.yml`, `.qa-gard/drafts/*.yml` |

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
| `source` | `file:<path>` (the scan read it there), `answer:<question id>` (a person said so) or `browser:<path>` (seen in the running app). |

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

- anything outside the repository's folder;
- dependencies, build output and version control (`node_modules`, `dist`, `.git`…);
- **files that may hold secrets**: `.env` and `.env.*` (but `.env.example` is read),
  keys and certificates (`.pem`, `.key`, `id_rsa`…), `.npmrc`, `.netrc`, and data files
  with `secret` or `credential` in their name.

What it reads is sent to the model provider, as with any coding assistant. See
[Security](security.md).

If the project has no `config.yml` and the scan finds the address the app answers on, it
writes a first `config.yml` with that `baseUrl`. Check it.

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
`steps` model. The model opens the app in a fresh browser as a visitor and:

- checks the facts it can check, and replaces a wrong one with what it saw
  (the source becomes `browser:<path>`); a fact from your answer is never replaced;
- records what only the running app shows;
- proposes a first set of flows, each one it walked through itself.

It is told not to delete anything and not to submit forms that pay, order or send
something to a real person, and it cannot leave the app's own host. Still: explore a test
environment, not production.

## Proposed flows

A flow the exploration proposes becomes a **draft**: it is listed on the project's page,
opened in the editor, tried, and then added to the suite or rejected. Nothing proposed is
ever run with the suite before you accept it. See
[Writing flows in the dashboard](authoring.md).

Read a proposal before you accept it. The model proposes what can be done in the app as
it is today; whether that is what the app *should* do is yours to say, and the checks are
where you say it.
