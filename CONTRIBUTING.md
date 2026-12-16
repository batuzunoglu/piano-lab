# Contributing to Piano Lab

Piano Lab welcomes bug reports, accessibility improvements, documentation, localization, music pedagogy feedback, and reproducible audio/DSP experiments. The maintainer reviews changes before merging them. Please discuss larger changes in an issue first.

## Start here

1. Fork the repository and create a focused branch from `main`.
2. Install Node.js 22.12+ (CI uses Node 24) and run `npm ci`, then `npm run dev`.
3. Read [AGENTS.md](AGENTS.md), [architecture](docs/ARCHITECTURE.md) and [manual tests](docs/MANUAL-TESTS.md).
4. Run `npm run build`, `npm test`, `npx playwright install chromium` (first time), and `npm run test:e2e`. Document what actually ran and any untested hardware.
5. Open a pull request; link the issue, explain the change, include reproducible tests and update relevant docs. Do not force-push or commit to the upstream default branch.

Look for [good first issues](https://github.com/batuzunoglu/piano-lab/labels/good%20first%20issue) and [help wanted](https://github.com/batuzunoglu/piano-lab/labels/help%20wanted).

## Acoustic and curriculum changes

Preserve independent attack identities, genuine wrong-note rejection, score durations, sustained notes and evidence labels. Use both classic and Academy arrangements when testing changes to shared practice logic. Report synthetic, SoundFont, and physical-piano measurements separately. Do not call emulated Chromium physical Safari testing. Preserve production model exclusions, existing local progress and the prototype checksum.

Only contribute recordings, scores, arrangements, code or assets that you have the right to submit; document provenance and license. By submitting original code intended for inclusion under the project MIT license, you confirm you have authority to offer it under those terms. Do not submit private audio, backups, device identifiers or copyrighted scores in public issues or PRs. See [LICENSE-SCOPE.md](LICENSE-SCOPE.md).

Use the [code of conduct](CODE_OF_CONDUCT.md). Security vulnerabilities should be reported privately per [SECURITY.md](SECURITY.md), not in a public issue.
