# English support and public repository implementation plan

Goal: offer complete English and Turkish UI and curriculum, present the app clearly, and publish the user-authorized public GitHub repository.

Architecture: a small local translation dictionary and React locale subscription, with Turkish source strings preserved. Translate curriculum display copies while preserving IDs, note events, progress keys and the original HTML. Persist a versioned language preference independently of progress. No backend or translation service.

Ruling: follow the user's autonomous implementation brief; no additional design approval is needed. Use the existing local testing copy because Desktop offloading previously stalled builds. There is no existing Git repository/worktree to isolate.

- [x] Add failing browser checks for English navigation, lesson practice, language switching without lost state, and reload persistence.
- [x] Implement locale storage, translation lookup/interpolation and document language; translate UI, accessibility, status/error messages and all catalogue teaching text. Verify original catalogue unchanged.
- [x] Create public-facing README with screenshots, portable setup, architecture, limitations and license attribution.
- [x] Run build, unit and browser suites, review language coverage and visually inspect English desktop/mobile. Document results.
- [x] Inspect publication file list and provenance. Initialize local Git, commit, create public `piano-lab` repository if available, push and verify remote visibility and commit.

Review focus: switching during practice must preserve note/session state; user-imported names must remain intact; corrupt or inaccessible locale storage must not break startup; translated lesson search/next lesson must retain identity; permission/backup errors must remain clear in both languages.

Publication verified: https://github.com/batuzunoglu/piano-lab, public, branch `main`. Hosting was not deployed. The initial commit preserves the original HTML and includes the tested bilingual app.
