# Public beta readiness

The public repository is not yet a public product launch. This plan separates development from publication. Do not announce on Product Hunt or Reddit until a maintainer has verified the gates.

## Repository administration (owner action)

- [ ] Settings > Rules > Rulesets: create active branch ruleset for default branch `main`, require pull requests (0 mandatory approvals while solo), require the existing GitHub Actions `verify` check (and `dependency-audit` after its initial run is reviewed), require conversation resolution, block force pushes and deletion, require linear history. No routine bypass. Use squash merges; do not require code-owner approval until another reviewer is available.
- [ ] Confirm repository collaborator permissions, squash merge enabled, and Actions default read permissions; keep fork PRs unprivileged and never run untrusted PR code with secrets.
- [ ] Enable GitHub Discussions and private vulnerability reporting, Dependabot alerts/security updates, secret scanning and push protection where available. Check security alerts and review git history for inadvertent secrets or private recordings. A configuration file is not proof of a clean security scan.
- [ ] Confirm proposed MIT license scope for project-owned code, and complete third-party audio and arrangement rights review. Resolve or exclude uncleared content; PitchPlease remains local-development-only.

## Hosted beta (owner action when ready)

- [ ] Review the production-only build, privacy notice, source/license notices, absence of private recordings and model weights, and HTTPS microphone permissions.
- [ ] In Settings > Pages choose **GitHub Actions** as source. Keep the repository Actions variable `PUBLISH_BETA` unset or `false` until ready. The intended workflow only deploys after verification and high/critical dependency audit pass on `main` and this variable is explicitly `true`; no fork PR deploys. If the workflow change is not present, do not enable publication.
- [ ] When release gates pass, set `PUBLISH_BETA=true` in Settings > Secrets and variables > Actions > Variables and dispatch Build and test on `main` (or merge the next reviewed PR). Check the actual deployment result, URL, HTTPS mic permissions, relative asset paths, no unexpected network requests, and progress backup/import.
- [ ] Each subsequent verified main update deploys automatically; disable the variable to stop future deploys (does not remove an already published site). Roll back via a reviewed revert PR. Do not publish from feature branches.
- [ ] Consider a versioned pre-release tag only after testing. Package version currently 1.1.0; do not invent a public release tag.

## Product readiness and communication

- [ ] Evaluate the four prior private recordings locally and add labeled negative cases; never commit the audio or private diagnostic logs.
- [ ] Test actual acoustic piano on macOS, real hardware MIDI, and physical Safari/iPhone; report untested platforms honestly. Include repeated notes, sustained accompaniment, loud/quiet dynamics, demo cancellation, latency, and feedback alignment.
- [ ] Verify both languages, responsive layout, keyboard accessibility, local storage and backups. Verify production excludes PitchPlease and beta recognition is clearly labeled.
- [ ] Update public README and screenshots to match the deployed build; use only cleared assets. Add a concise quick-start and public feedback links.
- [ ] Invite a small group of beta testers. Check each community's self-promotion rules before Reddit posts. Use the verified HTTPS URL in Product Hunt; avoid unsupported claims about acoustic accuracy or privacy.

Keep the checklist in this repository; maintainers can split remaining work into issues. No paid service is required for the intended GitHub Pages route.
