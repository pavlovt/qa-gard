# Flow groups

A project can be a git repository that qa-gard clones itself, in place of a folder you keep on
the machine. Such a git project holds **flow groups**: each one tests a branch, with flows of
its own, and you start, pause, stop or delete it as a whole.

**A group runs the code of its repository on the qa-gard machine, as the user qa-gard runs as,
with no sandbox.** Anyone who can push to the branch can run code there. Read
[Security](security.md#a-repository-can-make-qa-gard-run-a-command) before you add one.

## Add a git project

On the **Projects** page, choose **Git repository**, give its address and, if you like, a
description. It takes the permission to manage git projects. The address is one of:

```text
https://github.com/owner/shop.git
ssh://git@host.example/owner/shop.git
git@host.example:owner/shop.git
```

It may not hold a password or a token, and `http`, `file` and `ext::` addresses are refused.
The machine qa-gard runs on needs `git`, and reaches a private repository with its own git
setup: a credential helper or an ssh key. qa-gard never answers a prompt, so a git that would
have to ask fails. Adding the project only checks that the repository can be read; the clone
waits for the first group.

Git projects need a data folder: with `QA_GARD_DATA=:memory:` they are refused.

## Make a group

On the page of the git project, whoever manages git projects gives:

- **Name**: unique within the project.
- **Branch**: one the repository has now. The field suggests them, and a name it does not have
  is refused. Two groups may test the same branch, each with its own flows.
- **Limit for a set of runs**, in US dollars, optional. See
  [A spending limit](cost.md#a-spending-limit).
- **Start with the branch's flows**: when off, the flows and drafts the branch has are left out.

The group is prepared at once. All groups of all projects are listed in one table on the
**Projects** page, and a git project's page lists its own. Click a row to open a group.

## What a group holds

A group has a checkout of its branch and its own `.qa-gard` folder, both in the server's data
folder:

```text
repos/<project>              the clone
groups/<group>/code          the checkout
groups/<group>/files         its .qa-gard: config, flows, breaks, drafts, knowledge
```

The first preparing copies the branch's committed `.qa-gard` into the group (regular files
only). **Later commits to it are not taken over**, and qa-gard commits nothing back: the
group's folder is the only copy of what you write in it. So `pnpm suite` in CI does not see a
group's flows unless you copy them into the repository.

A group also has its own run history and spend. The git project's page adds up what all its
groups spent, those that were deleted since included. Test accounts and the app environment
belong to the git project, and its groups share them.

Everything else works as for any project, on the group's page: scan, explore, propose, write
and try flows, break testing and runs. Whoever manages git projects edits the group's `config.yml` there.

## The app

qa-gard starts the group's app from its checkout, as `config.yml` says:

```yaml config
baseUrl: http://localhost:3000
start:
  setup: pnpm install
  command: pnpm dev
```

A group's `config.yml` needs `start`. Without it, whatever already answers at `baseUrl` would
be tested in place of the branch, so everything that uses the app is refused.

`setup` makes the fresh checkout ready. It runs while the group is prepared, when the commit,
the line itself or the app environment has changed, and has 10 minutes. After a change of the
line or of the environment, runs, tries, explorations and hunts are refused until **Update**
or **Start** has run it. See [Starting the app](configuration.md#starting-the-app).

**App environment**, on the git project's page, holds what is not in git, one `KEY=VALUE` per
line: whoever manages git projects saves it, and only the names are ever shown again. It is added to the
environment of `setup` and `command`. No file is written into the checkout, so an app that
reads only a `.env` file does not get it.

Something else that already answers at the app's address, your own development server for
example, is not tested in place of the branch: the job fails and says so. Two groups with the
same `baseUrl` take turns, and the second **Start** is refused while the first is going.

## Preparing

Preparing is a job, with its log on its job page. It fetches the repository, puts the checkout
on the tip of the branch, copies the branch's `.qa-gard` the first time, and runs `setup`.
Changes to tracked files in the checkout are thrown away, and the log names them; untracked
files such as `node_modules` stay. **Update** does only this.

When it fails, the group is **not ready** until a later Start or Update succeeds. Nothing is
run on older code. The group's page says so and links to the log of the preparing that failed.

The setup command prints nothing to the log while it runs; the log says when it ended and how
long it took. A checkout with its installed packages can take hundreds of megabytes in the
data folder: one of a mid-sized pnpm workspace took 650 MB. Each group shows what it takes
**on disk**, in the tables of groups and on its page. It is measured after every preparing,
so what the app writes later is counted at the next one.

## Start, pause, stop, delete

| State | What it means |
|---|---|
| not ready | The checkout was never prepared, or the last preparing failed |
| idle | Prepared, nothing going on |
| preparing | The checkout is being brought up to date |
| running | A set of runs is going |
| paused | A set of runs is held |

- **Start** prepares the group, then runs all its flows, one after the other, as one set.
  When preparing fails, the set ends as an error and no flow is run.
- **Pause** holds the run that is going after its current step and starts no next one;
  **Resume** goes on. A pause during preparing takes effect before the first flow.
- **Stop** ends the set, and closes the app and the browser.
- **Delete** stops what is going on, then removes the checkout and the group's folder. **Its
  flows, drafts and run history go with it**; what it spent stays in the total of its git
  project. When files cannot be removed, the group stays, so that you can
  delete it again.

A restart of the server stops everything. Groups, flows and reports are kept, a set that was
going is shown as interrupted, and nothing starts again by itself. A git project can be
deleted once it has no groups.

## Who may do what

With sign-in on, it takes the permission to **manage git projects** to add or delete a git
project, to create, update and delete groups, and to edit a group's `config.yml` and the app
environment; the spending limit takes the permission to **change project settings**. An admin
has both, a member neither: see [Roles](sign-in.md#roles). Whoever may start runs can start,
pause, resume and stop, and whoever may edit flows edits them. With `QA_GARD_AUTH=off`, you
are an admin.

[Over MCP](mcp.md), a model can list the groups, work on their flows and start them, but not
create or configure them.
