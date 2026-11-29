# ScreenRec Project Rules

These rules apply strictly to `/home/dastoor/Projects/ScreenRec`.

## Auto-Commit, Push, and Release on Change Completion

Whenever you finish making requested changes in this repository (skip on read-only Q&A turns where no repository files were changed):

1. **Sync and Bump Version**
   - Bump the semantic version unless the user specifies an explicit version (`patch` for bug fixes/docs/config/rules, `minor` for new features, `major` for breaking changes).
   - Keep the version identical across all of the following:
     - `package.json` and `package-lock.json` (`npm version <ver> --no-git-tag-version`)
     - `src/version.ts` (`FALLBACK_APP_VERSION`)
     - `native/src/core.h` (`SCREENREC_VERSION`)
     - `README.md` (`screenrec_<ver>_amd64.deb` references)

2. **Build and Verify Before Committing**
   - Keep `#define _DEFAULT_SOURCE` and `#define _POSIX_C_SOURCE 200809L` in `native/src/*.c` (do not add `_GNU_SOURCE`) and keep `native/bin/screenrec` executable (`0755`).
   - Run the full native + web + `.deb` verification suite:
     ```bash
     make -C native clean && make -C native test
     npm run lint && npm run build && npm run build:deb && npm test
     ```
   - Do not commit or release if any build, lint, or test fails.

3. **Commit, Tag, Push, and Verify GitHub Release**
   - Stage changes, commit cleanly to `main`, and create an annotated tag `v<ver>`:
     ```bash
     git add -A
     git commit -m "<concise summary> (v<ver>)"
     git tag -a "v<ver>" -m "Release v<ver>"
     git push origin main "v<ver>"
     ```
   - Pushing `main` and `v<ver>` triggers `.github/workflows/release.yml`, which builds `screenrec_<ver>_amd64.deb` and publishes `ScreenRec v<ver>` on GitHub Releases (`ddastoor/ScreenRec`).
   - Wait for the release workflow run to complete (`gh run watch` / `gh run list`) and verify with `gh release view "v<ver>" --repo ddastoor/ScreenRec`. If CI does not publish it automatically, create the release directly with `gh release create "v<ver>" dist-deb/screenrec_<ver>_amd64.deb --title "ScreenRec v<ver>" --generate-notes`.
