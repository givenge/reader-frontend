# AGENTS.md

## Source of truth

This repository is the canonical source for the shared Vue frontend. `reader-worker/frontend` and `reader-rust/frontend` are Git submodules pinned to commits from this repository; consumers do not automatically follow its latest commit.

Make frontend changes here, then commit and push them. To consume a new version, update the `frontend` submodule pointer in each parent repository that should receive it and commit that pointer there. Fresh parent checkouts must initialize the submodule with `git submodule update --init frontend`.

## Development and build

```bash
npm ci
npm run dev
npm run build
npm test
```

`npm run build` writes this checkout's `dist/`. For Worker or Rust releases, build through the corresponding parent's `frontend/` submodule checkout so the artifact is produced at that project's expected `frontend/dist/` path.
