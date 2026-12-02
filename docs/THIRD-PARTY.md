# Third-party provenance and license review

## Audio

30 MP3 files in `public/audio` are extracted byte-for-byte from the original HTML. The prototype attributes them to TimGM6mb SoundFont, Tim Brechbill (2004), David Bolton (2010), GPL-2, rendered through FluidSynth. Full supplied license and source URL are retained in `public/audio/LICENSE.txt`; visible app attribution links to this file. No new samples, paid services or remote audio dependencies were added. The attributed upstream SoundFont source archive and Debian copyright record are now supplied in `third-party/timgm6mb/`. Its SHA-256 matches Debian's source manifest. [Debian's copyright record](https://metadata.ftp-master.debian.org/changelogs/main/t/timgm6mb-soundfont/timgm6mb-soundfont_1.3-5_copyright) identifies Tim Brechbill and David Bolton as authors and GPL version 2 as the SoundFont license. See the included provenance README for download links and checksum. The prototype's original rendering settings/tool versions are not available; no claim of bit-identical re-rendering from the SoundFont is made. The extraction script reproduces the supplied MP3s from the unchanged HTML.

## Music data

All 17 simplified pieces and all exercises are copied from the user-supplied prototype, not downloaded score files. The catalogue labels traditional melodies and themes by Beethoven, Brahms, Grieg and Dvořák, along with Pierpont and Hill references. This is a preservation migration, not a new jurisdiction-specific rights clearance. Further arrangement authorship and accuracy review is tracked for the teaching milestone; publication of the supplied source does not assign a new blanket license to the arrangements. Milestone 2 should document verified public-domain/original arrangements rather than imply these simplifications are authoritative scores.

## Software

Runtime: React and React DOM (MIT). Development: Vite (MIT), Vitest (MIT), TypeScript (Apache-2.0), Playwright (Apache-2.0), React/Node type definitions (MIT). Package metadata and licenses remain in the locked dependencies. `package-lock.json` pins the resolved dependency tree. Initial Vitest 3 advisories were removed by updating to patched tooling; final audit results are recorded in TEST-REPORT.md. None requires a paid service. No external fonts, analytics, CDN scripts, icons or stock images are used; the piano illustration is CSS.
