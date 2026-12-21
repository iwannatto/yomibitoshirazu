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

## Branch linker Lambda runtime override (temporary workaround)

`amplify/backend.ts` overrides the runtime of the branch linker Lambda
(`AmplifyBranchLinker/CustomResourceLambda`) to `nodejs24.x`.

**Why:** `@aws-amplify/backend` (as of 1.25.1) hard-codes `NODEJS_22_X` for it, and Lambda ends
Node.js 22 support on 2027-05-30.

**Revert when fixed upstream:** when updating `@aws-amplify/backend`, check `runtime` in
`node_modules/@aws-amplify/backend/lib/engine/branch-linker/branch_linker_construct.js`.
Once it is Node.js 24 or newer, delete the override block in `amplify/backend.ts` and this section.
