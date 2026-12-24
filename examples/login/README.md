# The login example

A tiny app with a login: a user name, a password and a one-time code. It is here to try
logging in with qa-gard, see [Logging in](../../docs/guide/login.md).

```sh
node examples/login/app.mjs   # http://localhost:4401
```

Its one account is in `test-account.json`. It is a throwaway made for this example: it
protects nothing and is used nowhere else, which is the only reason it is in a repository.
The accounts of your own app never are.

## With a code by e-mail

```sh
node examples/login/app.mjs --mail 4425
```

Now the app asks for an e-mail address only, and sends a code and a link to a mail server on
port 4425 of this machine. That server is qa-gard's [test inbox](../../docs/guide/login.md#codes-and-links-by-e-mail):
take the `#` off the `inbox` lines in `.qa-gard/config.yml`, and save the account of the role
`staff` with `staff@example.test` as its user name and no password.

## Running the flow

To run the flow, add this folder as a project in the dashboard, then enter the account of
the role `staff` under **Test accounts**: the user name, the password, and the `totp`
value as the TOTP secret.
