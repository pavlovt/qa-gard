# Vendored packages

Two packages that are not on npm yet are kept here as the tarballs `pnpm pack` made of them.
`apps/server/package.json` installs them by path.

| File | What it is | SHA-256 |
| --- | --- | --- |
| `hinojs-0.28.0.tgz` | Hino, the server framework | `cd97708b37a4222c003f477b08225631d2dcf76b3f5a37cccef595b04895ce27` |
| `brace-auth-0.3.0.tgz` | brace-auth, the sign-in | `f1708fea19f508ec313bc7609832e751d876a2c58a3e465ac3e13c43a3bb64aa` |

To check that a file is what this table says:

```sh
sha256sum vendor/*.tgz
```

When a tarball is replaced by a newer one, pack it from a tagged commit of its repository,
change its name and its sum here in the same commit, and say the version in the changelog.
