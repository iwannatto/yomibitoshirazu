# CLAUDE.md

## Dependency updates: regenerate the lockfile with `--package-lock-only` (temporary workaround)

After any dependency change (`npm install <pkg>`, version bumps, etc.), always run this before committing:

```sh
npm install --package-lock-only
npm ci --dry-run   # must print no "Missing: ... from lock file" lines
```

**Why:** `@aws-amplify/data-construct` / `@aws-amplify/graphql-api-construct` ship bundled
dependencies whose own dependencies a plain `npm install` drops from `package-lock.json`.
The Amplify build runs `npm ci` (see `amplify.yml`), which then fails with
`Missing: ... from lock file`. A lockfile written by `npm install --package-lock-only` contains
the entries; the next plain `npm install` removes them again.

Upstream issue: https://github.com/aws-amplify/amplify-category-api/issues/3537

**Revert when fixed upstream:** once that issue is fixed and the packages are updated,
`npm install` followed by `npm ci --dry-run` reports nothing missing. Then delete this section
and the matching comment in `amplify.yml`.

Alternative if this gets in the way: switch `amplify.yml` to `npm install` (used in commit c270222).
