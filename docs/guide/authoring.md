# Writing flows in the dashboard

You can write a flow file by hand ([Flows](flows.md) has the format). The dashboard gives
you three shorter ways to the same file, and one place where they all end up: the editor.

| Way in | What you give | What you get |
| --- | --- | --- |
| **New flow** | A goal, and the steps and checks you type | A draft |
| **Draft with the model** | A goal | Steps and checks written from the [app model](app-model.md), for you to edit |
| **Propose flows** | Nothing | The goals of your app's users, and drafts for the most important ones no flow covers |

## Drafts

A draft is a flow that is not part of the suite yet. It is a file in `.qa-gard/drafts`,
with the same format as a flow. Drafts are never run with the suite: you try them, edit
them, and then either **add them to the suite**, which moves the file to
`.qa-gard/flows`, or **reject** them.

A rejected draft is deleted, and remembered in `.qa-gard/rejected.yml` with the reason you
gave, so that the next proposal does not bring it back. Delete its entry there to allow it
again.

## The editor

Open it with **New flow** on a project's page, or with **Open** on a draft, or **Edit** on
a flow.

- **Goal** is what the user is trying to do, in one sentence. **Draft with the model**
  writes the rest from it: a title, steps and checks, using what the app model knows. It
  costs about a cent and replaces what is in the form, so use it first and edit after.
- **Id** is the name of the file. It is made from the title and can be changed until the
  first save.
- **Steps** and **checks** are edited in place; ↑ and ↓ reorder steps. A line you leave
  empty is dropped. [Flows](flows.md#writing-steps) says what makes a good step and a good
  check.
- **Try it** saves the draft and runs it against the app, as a job.
- **Save the draft** keeps it for later. **Add to the suite** makes it a flow.

For a flow that is already in the suite the buttons are **Save**, **Save and run** and
**Delete the flow**. Deleting removes the file from the repository; the history of its
runs stays.

## Trying a draft, and rewording a step

A try runs like any run, with one difference. In a run of the suite, a step that cannot
be done ends the run as failed. In a try, the run **waits** instead, with the browser
where the step left it, and the job page shows a box under the step:

- type new words and press **Try with these words**: the step is tried again with them,
  and the draft's file gets the new words;
- or press **Try the step again as it is**, when the app was just slow;
- or **Stop**.

This is for wording, not for making a failing app pass. If the step cannot be done because
the app is broken, you have found a bug: stop, and keep the flow as it is.

Checks are never reworded for you, in a try or anywhere else. A check that does not pass
is either a wrong check or a real bug, and only you can say which.

## Where a check comes from

This is the part of a generated flow to read with care. Code shows what the app *does*,
not what it *should* do. A check copied from the implementation passes on the very bug it
ought to catch.

So every check a model writes carries a `source`, shown under the check in the editor:

```yaml flow
id: no-duplicates
title: No duplicates
goal: The same item cannot be on the list twice
steps:
  - id: add-first
    do: Add "eggs" to the list
  - id: add-again
    do: Try to add "eggs" to the list a second time
checks:
  - id: once
    expect: '"eggs" is on the list exactly once'
    source: file:README.md
  - id: refused
    expect: The page says "eggs is already on the list."
    source: file:app.mjs
    guess: true
why: A list with the same item twice is wrong data the user acts on.
```

- A source that states intent is sound: documentation, an existing test, an answer you
  gave to a [question](app-model.md#questions) (`answer:<id>`).
- When only the implementation stands behind a check, it is marked `guess: true` and shown
  with a red **Guess** badge. Read it and decide: **This is the rule** confirms it,
  rewording it makes it yours. Either removes the mark.
- **A flow with a guess cannot be added to the suite.** The Accept button on the project's
  page is off for such a draft; open it and settle the guesses first.
- When the model cannot tell what should happen at all, it writes no check: it adds a
  question to the project's list instead.

`source`, `guess` and `why` matter only in a draft. A flow of the suite may keep `source`
as a note; `why` is dropped when the draft is accepted.

## Goals

**Propose flows** first lists the **goals**: what each kind of user comes to the app to
do, such as "get a refund for an order". Not one goal per page or form. They are kept in
`.qa-gard/knowledge/goals.yml` and shown on the project's page:

- ✓ a goal a flow of the suite covers, with the flow's name;
- ○ a goal no flow covers yet. **Write a flow** opens the editor with that goal filled in.

The job then ranks the uncovered goals, first by the damage if they break (money, access,
loss of data), then by how central they are, and drafts flows for the top ones. At most
ten at a time: a list nobody reviews is worth nothing. Run it again after you have dealt
with those.

It needs an app model, so [scan the repository](app-model.md#the-scan) first. It uses the
`scan` model and reads the repository the same way the scan does, to look up what the app
is meant to do. A proposal for a small app costs ten to twenty cents.

## After the code changes

When the repository is under git, a scan records the commit it read. **Propose from what
changed** then looks only at the files that changed since, uncommitted changes included:

- for behaviour that is new, it proposes drafts, as above;
- for each flow of the suite that the change may have made wrong, it leaves a note on the
  flow, with the reason, and a button **I have looked at it** to clear it.

It never edits a flow of the suite. A flow that follows every change of the code cannot
catch a regression: whether the flow or the code is wrong is yours to decide.
