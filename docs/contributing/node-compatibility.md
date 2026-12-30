---
key: node-compatibility
title: Node Compatibility
tags: [ contributing ]
description: How the codebase supports both Bun (dev/test) and Node.js (production) runtimes.
---

# Node Compatibility

Binder uses Bun for development, testing, and building. The production CLI runs on Node.js 22.12+.

## Build

```bash
bun run build          # bundle for Node
bun run start          # run under Node
bun run dev            # run under Bun (dev mode)
```

The build step (`packages/cli/build.ts`) uses `Bun.build()` with `target: "node"` to produce a single bundled file at `packages/cli/dist/index.js`. Native dependencies like `better-sqlite3` are marked external.

## Published packages

`@binder.do/cli` and `@binder.do/react` are the public packages. They share one version.

To release, run `bun run release` on a clean `main`. It sets the version in both packages, pushes a version tag and drafts the GitHub release. The tag starts the [release workflow](../../.github/workflows/release.yml), which tests the build, publishes both packages to npm and then publishes the GitHub release. Pushing any `v*` tag starts it, so agents must ask before they push one.

If publishing fails, run the failed job again. It skips a package that is already published. To test the build on GitHub without a release, start the workflow by hand.

`@binder.do/cli` has two entries:
- **`@binder.do/cli`** runs the CLI. Its types describe a `server.ts` module.
- **`@binder.do/cli/workspace`** opens a workspace from another program. This is the public API for local access.

`@binder/repo` and `@binder/utils` are internal. The build of each public package bundles their code and their types. Do not publish `@binder/repo/local`: it opens a workspace without the transaction log, undo and Markdown rendering, and the CLI cannot open a database that it created. The `@binder` scope on npm belongs to someone else, so a public package must use `@binder.do`.

`tsdown` builds the declarations of each package from its `tsconfig.types.json`, and the JavaScript of the React package. The build fails when the output imports a package that is not a dependency. `npm pack` and `npm publish` run the production build first.

Code in this repository uses the source of the public packages through the `binder-source` export condition. `tsconfig.json` and the build of the record browser set it.

## Platform-specific modules

When a module needs different implementations for Bun and Node, use the `*.bun.ts` / `*.node.ts` naming convention:

```
packages/repo/src/sqlite.bun.ts    # bun:sqlite + drizzle-orm/bun-sqlite
packages/repo/src/sqlite.node.ts   # better-sqlite3 + drizzle-orm/better-sqlite3
```

**Source code always imports the `.bun.ts` variant.** The build plugin automatically rewires `*.bun.ts` imports to `*.node.ts` at bundle time. No runtime detection, no conditional imports.

### Adding a new platform-specific module

1. Create `foo.bun.ts` with the Bun implementation
2. Create `foo.node.ts` with the Node implementation
3. Both files must export the same public API
4. Import from `./foo.bun.ts` in consuming code

The build plugin handles the rest.

## Testing

Unit and integration tests run under Bun. E2E tests can run against either runtime:

```bash
bun run test           # unit tests (Bun)
bun run test:e2e       # e2e tests against Bun dev runner
bun run test:e2e:node  # build + e2e tests against Node build
```
