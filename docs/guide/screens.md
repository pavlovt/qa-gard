# Screens: running on a phone

A flow says what a user is trying to do, not where a button is. So the same flow can run on
another screen, and what breaks there is a finding: a menu that cannot be opened, a button
under the keyboard's reach, a table that pushes the page off the side.

qa-gard has two screens:

| Screen | What it is |
|---|---|
| `desktop` | A window of 1280 × 800 with a mouse. The default. |
| `phone` | A screen of 390 × 844 that imitates a mobile browser: touch in place of a mouse, the page is told it is on a mobile device (its viewport tag is honoured, `pointer: coarse` matches), and the browser gives the name of Chrome on Android. |

It is Chromium in both cases. A phone run finds what depends on the size of the screen, on
touch and on what the app does for a browser that says it is mobile. It does not find what
only Safari on an iPhone does.

## Running on a phone

- **In the dashboard:** choose the **Screen** beside **Run all** on the project page:
  *Desktop*, *Phone*, or *Desktop, then phone*. **Run** on a flow uses the same choice. Each
  flow shows how its last run ended on each screen it ran on.
- **In CI:** `pnpm suite <repository> --devices desktop,phone`. See [Running in CI](ci.md#options).
- **Over MCP:** `run_suite` takes `devices`, and `run_flow`, `try_draft`, `run_break` and
  `run_breaks` take `device`. See [Driving qa-gard from a model](mcp.md).

A set that runs on both screens runs every flow on the first, then every flow on the second.
A run on a phone is named by its flow and the screen: `add-item@phone`. That is the name in
the set, in the report of `pnpm suite` and in what MCP answers. The [spending limit](cost.md#a-spending-limit)
is for the set as a whole, so both screens cost about twice one.

## What is different in a phone run

- **A click is a tap.** The page gets touch events and the click a browser makes of a tap.
- **Nothing can be hovered over.** When the model tries, it is told that a touch screen has
  no pointer. A menu that only opens on hover cannot be opened, the step cannot be done, and
  the run fails there: that is what a person with a phone would meet.
- **The model is told it holds a phone:** that the navigation may be behind a menu button, and
  that it must not get around something it cannot reach in a way a phone user could not, such
  as typing an address they would have no link to.
- **One more generic check.** Beside the [four that every run gets](break-testing.md#what-decides-that-the-app-broke),
  a phone run fails when a page was wider than the screen: *No page is wider than the screen*.
  Such a page has to be dragged sideways to be read, or the browser shrinks it until nothing
  can be. The page is looked at after every step, so a page a later step leaves is still
  noticed, and the evidence names the page, its width and the element that reaches furthest.

A wide table inside a part of the page that scrolls by itself does not fail that check: only
the page as a whole counts.

## A flow for one screen only

Some flows make no sense on one of the screens: an admin page nobody opens on a phone, or a
flow about the menu button that a desktop does not show. Say which screens a flow is for:

```yaml
id: reorder-posts
title: Reorder posts by dragging
goal: The admin changes the order of the posts
devices: [desktop]
steps:
  - id: drag
    do: Drag the last post to the top of the list
checks:
  - id: first
    expect: The post that was last is now first
```

Left out, the flow is for every screen. In the editor it is the two boxes under **Screens**.
A set leaves such a flow out on the other screen; a single run started on that screen still
runs it, since you asked for it.

## What it does not do yet

- Explorations and free hunting use a desktop.
- The break testing page runs its attempts on a desktop. Over MCP and at the API they take a
  screen.
- There is one phone size, held upright. No tablet, no turning the screen.
