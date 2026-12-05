# Git workflow

Two long-lived branches, no others:

- **`dev`**: all work. Commit here, run `bun run typecheck && bun test`, `git push`. A commit that resolves an issue says `Closes #N` in its message; GitHub closes the issue when a release brings the commit to `main`, so an open `on-dev` issue is expected.
- **`main`**: released code only. Every commit on `main` is a published version tagged `vX.Y.Z`. `main` moves only during a release, and only by fast-forward to `dev`.

`main` stays the GitHub default branch: `npx skills add levyxdev/litevision` and the README on GitHub and npm read from it, so users always get the released Skill and docs.

An urgent fix is an ordinary commit on `dev`, shipped as a patch release.

## Release

`main` moves only after npm has the version, so the Skill and README on `main` never run ahead of the package.

1. On `dev`: bump `version` in `package.json` and commit `Release X.Y.Z`.
2. Ask the User to run `npm publish`; logging in is theirs too. It runs the typecheck, tests and build first. If it fails, fix on `dev` and ask again. Wait for the User to say it is published.
3. `git switch main && git merge --ff-only dev && git tag vX.Y.Z && git push origin main dev vX.Y.Z`.
4. `gh release create vX.Y.Z --title X.Y.Z --generate-notes`, adding `--notes "The Skill changed: run \`npx skills update\`."` when `git diff --quiet vPREV vX.Y.Z -- skills/` fails. Remove `on-dev` from the issues the release closed.
5. `git switch dev`.
