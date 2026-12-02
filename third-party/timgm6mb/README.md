# TimGM6mb source and attribution

Piano Lab preserves 30 MP3 samples embedded in the supplied standalone prototype, which attributes its piano sound to TimGM6mb, rendered using FluidSynth. The samples and fallback HTML remain byte-identical to that prototype.

The upstream editable SoundFont is supplied here in its unmodified Debian source archive, alongside Debian's copyright record. The archive contains `TimGM6mb.sf2`. It is retained as the attributed sample source, not loaded by the app. No new rendering or sample replacement was performed.

- Authors: Tim Brechbill (2004), David Bolton (2010).
- SoundFont license: GNU GPL version 2; see [full license](../../public/audio/LICENSE.txt).
- [Debian package source](https://packages.debian.org/source/sid/timgm6mb-soundfont)
- [Archive download](https://deb.debian.org/debian/pool/main/t/timgm6mb-soundfont/timgm6mb-soundfont_1.3.orig.tar.gz)
- [Copyright record](https://metadata.ftp-master.debian.org/changelogs/main/t/timgm6mb-soundfont/timgm6mb-soundfont_1.3-5_copyright)
- [Upstream MuseScore commit](https://github.com/musescore/musescore-old/commit/90c33ef9d87b3f5ff92efd3b07d89eb455fb1fef)

Retrieved 2026-12-02. Archive SHA-256 (matches Debian's `.dsc` manifest):

```
af8f3a00e416dfb262bcaa904a1c84df04a51b72bbc1313aed012bc754bdf99b
```

The prototype does not include its original FluidSynth/MP3 rendering command or exact tool versions. The extraction script reproduces the included MP3s from the preserved HTML; reproducing them bit-for-bit from the SoundFont is not established. Attribution is based on the supplied prototype, with upstream license/provenance corroborated by Debian. The app source and musical arrangements are not relicensed by this notice.
