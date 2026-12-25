# Vendored packages

Two packages that are not on npm yet are kept here as the tarballs `pnpm pack` made of them.
`apps/server/package.json` installs them by path.

| File | What it is | SHA-256 |
| --- | --- | --- |
| `hinojs-0.29.0.tgz` | Hino, the server framework | `e66fde48ed9bc416f1fb48a7df5cb8bc255f419f0379c3af769b83ee43469ce6` |
| `brace-auth-0.6.0.tgz` | brace-auth, the sign-in | `5871eca0060c2a86bbe065fd740ae9b90d8451d2cafc1074c8947e96a8d82d80` |

To check that a file is what this table says:

```sh
sha256sum vendor/*.tgz
```

When a tarball is replaced by a newer one, pack it from a tagged commit of its repository,
change its name and its sum here in the same commit, and say the version in the changelog.
