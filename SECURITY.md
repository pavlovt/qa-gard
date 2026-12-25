# Security policy

## Reporting a vulnerability

Please report a security problem in private, not in a public issue, discussion or pull request.

Open the [Security tab](https://github.com/pavlovt/qa-gard/security) of this repository and choose
**Report a vulnerability**. The report is visible only to you and the maintainer.

A report is easiest to act on when it says:

- the version (or the commit) it was found in;
- what it takes: a flow file, a page under test, a request to the dashboard or the MCP server;
- the steps or a small script that shows it, on a setup of your own;
- what it leads to, and what you did not check.

Test only on your own installation, never on someone else's site or data.

## What to expect

- An answer within a few days that says whether the report is confirmed.
- A fix, and a note of it that starts with "Security:".
- Credit if you want it, under the name you give.
- A CVE through a GitHub security advisory where the problem calls for one.

Please keep the report private until the fix is out.

## Supported versions

Fixes go into the latest version on the `main` branch. Older versions are not patched: the fix is to update.

## Scope

In scope: the code of this repository: the runner, the dashboard, the CLI and the MCP server. That includes a
page under test, or a flow from someone else, making qa-gard do more on the machine that runs it than the
flow says.

Out of scope: what a flow you wrote yourself does to the app you pointed it at, a dashboard put on the open internet,
and problems in a dependency that can't be reached
through qa-gard: report those to the dependency.
