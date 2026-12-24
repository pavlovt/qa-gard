# Running by itself

A suite that only runs when someone presses **Run all** finds a broken flow days late. Two
settings of a project make it run and report without anyone there:

- a **schedule**, which starts the suite at a time of day, and
- a **notification**, which tells an address of yours when a set of runs did not pass.

Both are on the project's page, under **Runs by itself**, and it takes the permission to change project settings to set them. They
are kept with the project on the server, not in `config.yml`: the address of a notification
often holds a secret, and `config.yml` is committed.

For a pipeline that runs on every push, use [`pnpm suite` in CI](ci.md) instead. The
schedule is for the server you keep running.

## The schedule

| Setting | What it is |
|---|---|
| Time | The time of day the suite starts, on a 24-hour clock. |
| Days | The days of the week. Monday to Friday unless you say otherwise. |
| Screens | Desktop, phone, or both. See [Screens](screens.md). |

- **It is a set of runs like Run all**: every flow of the suite, one after the other, with
  the project's [`reset` command](configuration.md#resetting-the-test-data) before each run
  and the app started if `config.yml` says how. For a [flow group](flow-groups.md) it is the
  group's **Start**: the checkout is brought up to date first.
- **It needs a spending limit.** A schedule spends money with nobody watching, so it is
  refused for a project that has no [limit for a set of runs](cost.md#a-spending-limit), and
  the limit cannot be taken away while the schedule stands. The limit is for each set: a
  suite that starts every working day may spend the limit every working day.
- **The time is the clock of the machine the server runs on**, in its time zone.
- **The start is made within an hour of its time.** The server looks every 30 seconds. A
  server that was down for that hour does not catch up later, and the suite starts once a
  day at most.
- **When a set is running already** on that app at the time, the start waits for it and is
  made when the set ends, if that is within the hour.
- **When the start is refused** (the config cannot be read, there are no flows, the app's
  address is in use by another project's set), the page says so under the schedule, with the
  reason. Nothing is retried until the next day.

A server that is not running starts nothing. On a laptop that sleeps, the schedule sleeps
with it.

## The notification

Give the project an address. When a set of runs ends and not everything passed, qa-gard
sends it a `POST` with a JSON body. Tick **Also when everything passed** to hear of every
set.

It is told of every kind of set: Run all, Run 3 times, all break attempts on a flow, and a
start by the schedule. A single run is not a set, and is not told of. Nor is a set that was
cut short because the server was stopped.

```json
{
  "text": "qa-gard: shop: 1 of 2 runs of the suite did not pass: checkout (failed).",
  "project": { "id": "0b6f…", "name": "shop" },
  "set": {
    "id": "5c1e…",
    "kind": "flows",
    "ended": "done",
    "scheduled": true,
    "spent": 0.84,
    "limit": 5
  },
  "passed": false,
  "runs": [
    { "name": "login", "status": "passed", "job": "9a2d…" },
    { "name": "checkout", "status": "failed", "job": "77f0…" }
  ],
  "url": "https://qa.example.com/projects/0b6f…"
}
```

| Field | What it is |
|---|---|
| `text` | One line that says it all, for a chat tool that shows a `text`. |
| `set.kind` | `flows` (the suite), `breaks` (the break attempts on `set.flow`) or `repeat` (`set.flow` several times over). |
| `set.ended` | `done`, or why the set ended early: `stopped`, `limit`, `error`. |
| `set.scheduled` | `true` when the schedule started it. |
| `set.spent`, `set.limit` | US dollars at list prices; `null` when not known, or when there is no limit. |
| `passed` | `true` only when the set ran to its end and every run passed. |
| `runs` | Every run of the set. `name` is the flow, with "on a phone" where it ran on one. `status` is `passed`, `failed`, `stopped`, `error`, or `not run`. |
| `url` | The project's page. Only when the server knows its own address ([`QA_GARD_ORIGIN`](configuration.md#the-server-environment)). |

What to know about it:

- The body has no evidence and no screenshots: it says which runs to open.
- **The address is never shown again**, to anyone: the page says only which host it is on.
  To change it, type a new one.
- The request waits 10 seconds for an answer, is sent once, and does not follow a redirect.
  An answer that is not a 2xx, or none, is shown on the page under the notification, without
  the address.
- qa-gard sends from the machine the server runs on, so an address inside your network works,
  and whoever sets it can make the server call any address it can reach. That is one more
  reason why it takes a permission.
- A tool that wants another shape than this body needs a small relay of your own in between.

## Over the API

Both are fields of `PATCH /api/projects/<id>`, for who may change project settings. `null` takes a setting away:

```json
{
  "limit": 5,
  "schedule": { "at": "06:30", "days": [1, 2, 3, 4, 5], "devices": ["desktop", "phone"] },
  "notify": { "url": "https://hooks.example.com/T0/B0/secret", "always": false }
}
```

`days` are 0 for Sunday to 6 for Saturday.

## What it does not do yet

- One schedule for a project, once a day. Not "every hour", and not "on every push": that is
  what [CI](ci.md) is for.
- The suite only: break attempts are not scheduled.
- No e-mail. The notification is the POST above.
