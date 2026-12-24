# Flows

A flow is a YAML file in `.qa-gard/flows`. Its file name is up to you; its `id` is what
qa-gard calls it. You can write the file by hand or in the dashboard's editor: see
[Writing flows in the dashboard](authoring.md).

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
  - id: refused
    expect: The page says that eggs is already on the list
  - id: once
    expect: '"eggs" is on the list exactly once'
```

## Fields

| Field | Required | What it is |
|---|---|---|
| `id` | yes | Lower-case letters, digits and hyphens. Unique in the project. |
| `title` | yes | The name shown in the dashboard. |
| `goal` | yes | What the user is trying to do, in one sentence. |
| `role` | no | Who the user is: `admin`, `editor`. Left out, the user is a visitor who is not logged in. |
| `needs` | no | Data that must exist before the run, as a list of sentences. |
| `steps` | yes, at least one | Each has an `id` and a `do`. |
| `checks` | yes, at least one | Each has an `id` and an `expect`. |
| `never` | no | What must never be true at the end, each with an `id` and an `expect`. See [Break testing](break-testing.md). |
| `devices` | no | The screens the flow is for: `[desktop]`, `[phone]`. Left out, every screen. See [Screens](screens.md#a-flow-for-one-screen-only). |

The `id` of a step is unique among the steps. A check and a `never` rule share one list
of ids.

Every run is also judged by four generic checks that nobody writes: no server error, no
uncaught error in the page, no blank page, nothing left loading. See
[What decides that the app broke](break-testing.md#what-decides-that-the-app-broke). A run on a
phone has a fifth: no page is wider than the screen ([Screens](screens.md)).

A check may also have a `source`, and in a draft `guess: true`; a draft may have a `why`.
A model writes these when it drafts a flow: see
[Where a check comes from](authoring.md#where-a-check-comes-from).

A flow whose `role` is one the project logs in for starts logged in: see
[Logging in](login.md). `needs` is recorded and told to the model. qa-gard does not create that
data itself: the [`reset` command](configuration.md#resetting-the-test-data) of `config.yml` is
where it is made, before every run.

## Writing steps

A step is done in a conversation of its own. The model is told what the earlier steps did,
then does this one and nothing beyond it.

- **One action per step.** "Add eggs to the list", not "Add eggs, then remove them and
  check the count". When a step fails, you want to know which action it was.
- **Say what, not how.** "Log in as the test admin" survives a redesign; "click the blue
  button in the top right" does not.
- **Give the exact data.** Put the text to type in quotes: `Add "oat milk" to the list`.
- **An attempt is still a step.** "Try to add eggs a second time" is done when the form was
  submitted, also if the app refused. Whether the refusal is right is for a check.

## Writing checks

A check is judged after all steps, by looking at the page. The model may scroll and open
pages to look, and is told not to change anything.

A message that closes by itself, such as a toast, is gone by then. So the browser records
what the page announces during the steps (alerts, statuses, live regions and toasts), and
the check is given that list too. A message the app shows in none of these ways is only in
what the step reported: check it with a step that looks, or make it a state that stays.

- **Check what the user came for**, not what the page happens to show: "The order page
  shows an order number", not "A green banner appears".
- **One fact per check.** Two facts in one check fail together, and you cannot tell which.
- **Make it decidable.** "The count matches the number of items on the list" can be
  decided. "The page looks right" cannot.
- **Check the bad outcome too.** After a refused action, check both that the app said so
  and that nothing changed.

The evidence of a check is the model's own account of what it saw, with exact words and
numbers from the page. Read it when a result surprises you.
