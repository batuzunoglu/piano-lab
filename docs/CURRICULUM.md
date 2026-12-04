# Piano Lab — Piano Academy V1 Curriculum

## Pedagogical Design Principles

Piano Academy V1 is designed for **adult learners**, including musicians who already play another instrument and want systematic piano fluency rather than falling-note mimicry.

Core principles informed by respected adult piano and graded conservatory frameworks (Faber Adult Piano Adventures, Alfred's Adult All-in-One, RCM, ABRSM, University of Oklahoma Group Piano, Flowkey, and Piano Marvel — without copying proprietary materials):

1. **Integrated musicianship from Module 1:** Reading, ear training, rhythm, healthy physical technique, theory, and creativity evolve together in every module rather than waiting years for theory or ear training.
2. **Landmark & interval-based reading:** Learners anchor on Middle C (`C4`), Treble `G4`, and Bass `F3`, reading contour via steps (`2nds`) and skips (`3rds`, `4ths`, `5ths`) rather than counting staff lines slowly.
3. **True simultaneous note groups:** Two-hand coordination, blocked chords, and accompaniment patterns are evaluated as simultaneous `NoteGroup` events (`src/practice/groups.ts`), preserving distinct behavior for MIDI held chords, screen clicks, and opt-in experimental acoustic chord recognition.
4. **Honest evidence & rhythm separation:**
   - Untimed **Wait mode** (`mode = "wait"`) advances when target pitches are played and **never awards rhythm mastery** (`rhythmAccuracy = null`).
   - Timed **Rhythm mode** (`mode = "rhythm"`) keeps metronome timing active and separates pitch accuracy from beat-timing accuracy.
   - **Self-check** completions carry explicit `"self"` evidence weight separate from verified MIDI (`"midi"`), microphone estimates (`"microphone"`), and screen checks (`"screen"`).
5. **Progressive hint fading:** Reading lessons transition cleanly from combined staff + piano roll to standard VexFlow staff view with key names and finger numbers hidden.

---

## 12-Module Architecture

### Active Course — Modules 1–6 (30 Interactive Lessons, 12 Repertoire Pieces)

| Module | Focus Area | Primary Skills | Lessons | Linked Repertoire |
| --- | --- | --- | --- | --- |
| **1 · Piano Fundamentals** (`mod-01`) | Posture, hand arch, 2/3 black-key groups, white-key map, mirror fingering (`1–5`), octave shifts | `keyboard`, `technique`, `two-hand` | `acad-01-01` .. `acad-01-05` (5) | `rep-01` Morning Walk, `rep-02` Dance of the Two Black Keys |
| **2 · Music Reading & Staff** (`mod-02`) | Middle C / G4 / F3 landmarks, steps (`2nds`), skips (`3rds`), bass clef fluency, grand staff | `reading`, `keyboard`, `scales-intervals`, `two-hand` | `acad-02-01` .. `acad-02-05` (5) | `rep-03` Landmark Melody, `rep-04` Au Clair de la Lune |
| **3 · Rhythm, Meter & Technique** (`mod-03`) | Quarter/half/dotted-half/whole values, `3/4` meter & rests, eighth subdivisions, legato vs staccato, repeated-note wrist release | `rhythm`, `technique`, `reading`, `ear-training` | `acad-03-01` .. `acad-03-05` (5) | `rep-05` Northern Wind Waltz, `rep-06` Twinkle Twinkle |
| **4 · Intervals & Scales** (`mod-04`) | Half/whole steps & accidentals, melodic/harmonic `2nds–5ths`, C major 1-octave scale (`1-2-3 · 1-2-3-4-5`), G & F pentachords, A natural minor | `scales-intervals`, `reading`, `technique`, `ear-training` | `acad-04-01` .. `acad-04-05` (5) | `rep-07` G Major Highlands, `rep-08` Scarborough Fair |
| **5 · Chord Fundamentals & Harmony** (`mod-05`) | Major & minor triad formulas (`4+3` / `3+4`), unguided chord builder, 1st/2nd inversions & voice leading, dominant `G7`, I–IV–V–I melody harmonization | `chords`, `scales-intervals`, `ear-training`, `two-hand` | `acad-05-01` .. `acad-05-05` (5) | `rep-09` I–IV–V–I Pop Progression, `rep-10` Classical Cadence Prelude |
| **6 · Two-Hand Coordination** (`mod-06`) | Contrary motion, held open-5th bass + melody, Alberti bass texture, `3/4` waltz accompaniment, Little Classical Prelude capstone | `two-hand`, `chords`, `rhythm`, `reading`, `technique` | `acad-06-01` .. `acad-06-05` (5) | `rep-11` Beethoven — Ode to Joy, `rep-12` Petzold — Minuet in G Theme |

### Planned Roadmap — Modules 7–12 (Honest Non-Completable Roadmap)

Modules 7–12 have `status: "planned"`, explicit pedagogical objectives, zero placeholder exercises, and disabled completion controls in the UI until authored:

- **7 · Harmony & Chord Progressions** (`mod-07`): `ii–V–I`, relative minor harmony, syncopated & broken-chord patterns.
- **8 · Advanced Chords & Inversions** (`mod-08`): `maj7`, `min7`, `sus2/sus4`, slash chords voiced across two hands.
- **9 · Accompaniment Patterns & Arpeggios** (`mod-09`): `3/4` waltz, pop ballad arpeggio textures, pedal synchronization.
- **10 · Musical Expression** (`mod-10`): Dynamic balance (`melody > accompaniment`), phrase shaping, rubato.
- **11 · Ear Training & Sight Reading** (`mod-11`): Unseen 8-bar sight reading and melodic playback by ear.
- **12 · Practical Musicianship & Improvisation** (`mod-12`): Transposition, lead-sheet realizations, structured improvisation.

---

## Optional Placement & Adaptive Spaced Review

- **Optional Placement (`PLACEMENT_QUESTIONS`, `src/academy/adaptive.ts`):** 8 diagnostic questions across keyboard geography, treble/bass reading, meter, scales, triads, inversions, and interval ear training. Recommends a starting module (`mod-01` .. `mod-06`) without locking earlier modules. Placement alone caps baseline skill estimates at `<= 45%`.
- **8-Skill Mastery Tracker:** Tracks `keyboard`, `reading`, `rhythm`, `technique`, `scales-intervals`, `chords`, `two-hand`, and `ear-training`.
- **Daily Plan & Spaced Review:** Suggests the next uncompleted active lesson, due review items scheduled by accuracy/evidence (`1–5` days), weakest skill focus, and linked module repertoire.
