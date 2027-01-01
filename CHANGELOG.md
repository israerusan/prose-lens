# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.5] - 2026-12-31

A hardening release from repeated rounds of outside review (Codex and Claude).

### Fixed
- **Settings are never lost to a damaged or half-synced file.** Obsidian's own
  save and load hide failures, so Prose Lens now reads and writes its settings
  file directly. A file that won't parse at startup is copied aside, byte for
  byte, before defaults load; one that can't be read holds every save for the
  session instead of writing defaults over your license key, ignore list and
  paused notes, until the file can be read again. A half-synced file arriving
  mid-session is ignored rather than replacing good settings, and a failed save
  says so once.
- **The settings tab no longer rebuilds under you.** Obsidian redraws a
  plugin's settings tab whenever its settings file changes, and counted each of
  Prose Lens's own saves as a change: every toggle dropped keyboard focus, a
  held slider was destroyed mid-drag, and keystrokes after a pause in the
  license field went nowhere. The tab now redraws only for a real change from
  another device.
- **Undo restores a mark.** Deleting a marked word and undoing it brought the
  word back without its mark.
- **HTML character references** (`&amp;`, `&mdash;`) are no longer counted as words, and an
  escaped `\![text][id]` reads as the link it is, not as an image.
- **Names aren't adverbs.** Emily, Kelly and other capitalised -ly words inside
  a sentence are no longer marked, including right after dialogue
  (`"We should go," Rowly said.`). An adverb opening a quotation, following
  a colon or a dash (`"*Slowly*, now."`, `Step one: Carefully…`,
  `— Suddenly…`, also on the line after the colon) still is.
- **What the mask hides matches what Obsidian shows:** an HTML comment ends at
  its first `-->`, even with a `<!--` inside it; inline math, code and
  comments are paired in one pass, so a backtick inside `$…$` no longer hides
  the next sentence; a code fence or heading inside a `%%` comment is comment
  text, and a comment opener or backtick line inside math is math; a code span
  running on to the next line hides what is inside it, and neither it nor a
  stray `$$` in prose can pair with backticks or an `echo $$` in a later code
  block (both hid the rest of the note); a `$` inside a link or URL
  (`?$select=`, `$filter`) is part of the URL, not the start of math, and a
  URL with parentheses (`…/wiki/Mercury_(planet)`) is one URL; links are read
  as Obsidian reads them, so link text with brackets or an image in it, a
  badge (`[![build](badge.svg)](…)`), a wrapped label, a title and a long
  pasted image are all markup, and an escaped `\[` is text; a code fence
  in a list item after a task checkbox is code; an escaped `\$` is a dollar
  sign, not math; long comments and `$$` blocks are no longer cut at 5,000
  characters; indented code inside a
  blockquote is code; reference links keep only their visible text (including
  a definition whose link is on the next line), and a line like
  `[Update]: the server was moved` is prose, not a link definition.
- **Long-sentence tint and sentence heat no longer paint inline code and math**
  inside the sentence (even wrapped in bold); bold, italics, links, HTML tags and tags
  stay part of it.
- **"Since you opened this note" starts when you open it.** Edits typed before
  the first analysis (which waits for a pause in typing) were folded into the
  starting point, so the revision delta showed no change for them. A note
  opened over the size limit and cut down since has no delta, rather than
  analysing the oversized opening text. Renaming the note keeps its starting
  point.
- **Passive marks can be ignored.** The right-click item now reads `Ignore
  "was written" everywhere (marked as a passive phrase)`, says it applies
  everywhere, and isn't offered while marks are off.
- **One word per state.** "Pause or resume analysis in this note" is what the
  command does, and the status bar and panel now say *paused* for it; a note
  over the size limit says *Note too long*, and the command explains the limit
  instead of pausing it. Focus mode says why it won't dim a paused or
  oversized note.
- **License status says what's wrong.** A key for another product, or one cut
  short by an email client, says it didn't verify and why, updating as you
  type, instead of "Free tier active" beside a buy button. A paste of only
  spaces is treated as no key.
- **Reading view:** panel rows scroll the rendered note; next/previous mark
  shows one notice at a time instead of stacking them.
- **Keyboard, screen readers and contrast:** panel rows are keyboard buttons
  and keep focus while the panel updates as you type; the rhythm map is one tab
  stop, walked with the arrow keys, instead of up to 600, and keeps its place
  and scroll position as you type; echo rows announce
  their word; one tooltip instead of two; the rhythm map scrolls past 320px;
  every rule has its own underline shape, and long sentences stay visible in
  forced-colors mode.
- **Status bar:** turning the grade off removes the item instead of leaving a
  blank gap, and a note with nothing to grade says "Prose" instead of nothing.
- **The ignore menu only offers words from the note you're in.** Right-clicking
  in a Canvas card or a hover preview matched that editor against the active
  note's marks.
- **The revision delta** has a doubled-words row, and uses the same rule names
  as settings.
- No first-run welcome after a settings recovery.
- **Sentences no longer break after a title or an initial.** "Then Mr. Kelly
  walked…" was two sentences, and "J. R. R. Tolkien" four, which lowered the
  grade and cut long-sentence marks short. Titles (Mr., Dr., Prof.), e.g.,
  "at St. Paul's", Fig. 3 and initials now stay inside their sentence; a
  sentence that ends on a time (3 p.m.), a unit (40 ms), Jr., Elm St., the U.S.
  Oak Dr., World War I, Plan B or a letter ("plan A.") still ends there. Lettered options on their own lines ("A. Paris" / "B. London") are one sentence each.
- **The license field keeps focus** when a keystroke turns Pro off (the tab
  redraws around it).
- **Walking marks with a hotkey** shows each mark's notice for its full time;
  a third press a second apart used to flash its notice for a moment.

## [1.1.4] - 2026-11-28

Fixes from an outside-model review (Grok, Copilot, Codex).

### Fixed
- **Settings synced from another device are no longer overwritten.** Prose Lens read
  `data.json` only at startup, so the next toggle (or renaming a muted note) wrote its stale
  copy back and dropped a license key, ignore list or mute added elsewhere. It now reloads
  when Obsidian reports the file changed (Obsidian 1.5.7+), and an open settings tab shows
  the new values.
- **"Click to walk" starts over in each note.** The panel kept its place per rule across
  notes, so the first click on a rule in a new note jumped to its second mark.
- **Closing or deleting a note clears its grade.** When the last tab of a note closed and a
  non-note view took focus, the status bar and panel kept showing the closed note's numbers.

## [1.1.3] - 2026-11-26

Hardening from adversarial review rounds with two outside models. Every fix has a regression
test, and a random-Markdown fuzzer now checks that the mask never moves an offset.

### Fixed
- **Prose no longer vanishes after some code blocks.** A fence opened on a list item's own
  line (`- ```js`, including task items), a fence under a list item that was not closed yet,
  and a `>` line inside a list fence each used to hide every paragraph after them.
- A `<!--`, `$$` or stray backtick inside a code fence no longer pairs with text after the
  fence and hides it.
- Obsidian `%%comments%%` are skipped, inline or across lines. Reading view hides them, so
  they no longer move the grade or collect marks.
- A wikilink alias (`[[Note|the words you see]]`) is analysed as part of its sentence. The
  link target is still skipped.
- A setext heading (text above a `===` or `---` line) is treated as a heading, not prose. A
  `---` under a list is still a divider, and the list stays prose.
- Indented code inside a list item is skipped.
- A line that merely starts with `|` is prose. Row-shaped lines are still skipped as a table.
- An escaped backtick (`` \` ``) no longer opens a code span.
- A full stop after a bare URL ends the sentence, instead of merging it with the next one.
- A list item or quote wrapped across lines is one sentence again, not one per line, so the
  grade and the long-sentence rule see what you wrote. A callout title stays separate.
- Passive voice and phrase marks never reach across inline code (``was `x` deleted``), and
  they do reach across emphasis and links (`was **quietly** dropped`, `was [rejected](url)`).
  Phrases no longer run across a paragraph break.
- Passive voice no longer fires on states: "was born", "were done by noon", "were gone",
  "got married". With an agent ("done by the contractors") it still does.
- Contracted passives are marked: "you're invited by Sam", "it's written by Alice". A bare
  "he's assigned a task" is left alone, because `'s` there means "has".
- Right-click "Stop marking" right after typing offers the mark under the cursor, not the
  one that used to sit there. The menu now says "an adverb", not "a adverb".
- The free panel's de-slop count matches what Pro would mark. It used to count ignored
  phrases and phrases already inside another mark.
- "Since you opened this note" no longer reports changes you did not make after unlocking
  Pro, switching a rule, or ignoring a word. The opening text is re-scored under the new
  settings.
- Deleting a note clears its cached analysis and baseline, so a new note at the same path
  starts clean.
- Focus mode no longer un-dims the whole note when the cursor sits between sentences, on a
  blank line, or in a heading.
- The reading-ease label uses Flesch's own bands (65 is "Standard", not "Easy").
- The two sentence-length sliders always show the thresholds actually in force.
- Clicking an echo walks through its occurrences, instead of jumping to the first one.

### Performance
- Toggling the status bar, hiding Pro sections, or typing a license key no longer makes
  every open note re-analyse itself.
- The rhythm map draws at most 600 bars. On longer notes each bar shows the longest sentence
  in its stretch, so a note of tens of thousands of short lines no longer stalls the panel.

## [1.1.2] - 2026-11-21

Fixes from a multi-model review of 1.1.1.

### Fixed
- Tables written without outer pipes (`Name | Result` over `--- | ---`) are skipped like
  any other table. Their cells used to be marked and counted as prose.
- Inline code longer than 1,000 characters is skipped. A long one-line command or regex
  used to be marked as prose.
- A `>` inside a quoted HTML attribute (`title="a > b"`) no longer ends the tag early
  and exposes the rest of the attribute to the rules.
- Clicking a panel row, or running next/previous mark, right after typing now lands on
  the right mark. Positions from the last analysis used to lag behind the edits.
- Renaming a note (or its folder) no longer blanks the status bar and panel on the next
  tab switch.
- Deleting a muted note forgets the mute, so a new note at the same path is not silently
  muted.
- "Mute style marks in this note" and next/previous mark work while the prose panel has
  focus.
- Panel rows are clickable when the panel is in a popout window.

### Performance
- A hidden prose panel (a background sidebar tab, a collapsed drawer) no longer rebuilds
  itself after every analysis; it catches up when shown. On a long note that was one
  element per sentence rebuilt on every typing pause.
- Inline-code matching is linear for any input, without the old length cap.

## [1.1.1] - 2026-11-21

A fix-only release: making every documented behaviour actually hold.

### Fixed
- Right-click "Stop marking" now works on phrase marks (hedges like "I think", clichés,
  multi-word de-slop phrases) and curly-apostrophe words. It used to appear only when the
  mark was a single word identical to the word under the cursor.
- Muting a note survives renaming or moving it (including a renamed parent folder); the
  revision-delta baseline carries over too.
- Indented lines that are prose under CommonMark — a wrapped paragraph continuation, a
  continuation paragraph inside a list item — are no longer masked as code, so marks fire
  on them. Real indented code is still skipped.
- Callout markers (`> [!note]`) are treated as syntax, so their "!" no longer splits off a
  wordless sentence that skewed the grade and rhythm map.
- Wordless fragments ("2024.", a stray "!") are no longer counted as sentences.
- Next/previous mark commands are unavailable while style marks are switched off, instead
  of jumping to highlights that aren't drawn.
- A quiet (modal) passive keeps the passive's double underline instead of borrowing the
  hedge's dotted one, so every rule keeps a distinct shape.

## [1.1.0] - 2026-07-31

The release that makes the plugin explain itself. Installing it used to do nothing
observable: marks appeared in seven colours documented nowhere, the panel that explains them
was reachable only from the command palette, and the free tier's one interactive feature was
broken.

### Added

- **A legend, in the panel.** "Marks in this note" lists every active rule with a live count
  and a sample painted with that rule's own mark class — so the key cannot drift from what
  the editor draws. Click a row to walk that rule's marks one at a time.
- **A ribbon icon**, and a first run that opens the panel exactly once. No modal, no tour, no
  second occurrence.
- **Go to next / previous style mark** commands. No default hotkeys; bind what you like.
- **Distinct underline shapes** per rule — solid, double, dotted, dashed, wavy — so the marks
  are still distinguishable without colour, and in forced-colours mode, where every hue
  collapses to one system Highlight.
- **A filler count for the free tier.** The panel says how many de-slop phrases a note
  contains. Pro still shows where they are; free now knows whether there is anything to look
  for.
- **Hide Pro features**, a setting that removes every Pro section from the panel outright.
- **A status bar that explains itself** — what the grade means, and that clicking it opens
  the panel.

### Fixed

- **Clicking anything in the panel did nothing.** Both the rhythm bars and the Pro echo rows
  resolved the target note with `getActiveViewOfType(MarkdownView)`, which returns null
  precisely because clicking a panel row makes the sidebar leaf active. The same bug made a
  Pro user's first look at the revision delta read "No baseline yet."
- **Focus mode dimmed the wrong sentence while typing.** The analysis is debounced, so its
  sentence offsets lag the cursor; they are now mapped through the intervening edits.
- **The revision baseline was dropped for background tabs.** Since Obsidian 1.7 a deferred
  tab holds a `DeferredView`, so eviction treated every unfocused note as closed and "Since
  you opened this note" quietly meant "since you came back to it."
- **A muted or over-sized note no longer looks broken.** The panel and status bar say which
  it is, how large the note is, and where the limit lives, instead of claiming there is no
  prose.
- **A corrupt `data.json` can no longer disable the plugin silently.** Every field is now
  coerced against its default; a `null` note-size limit used to skip analysis on every note
  forever, with no error anywhere.
- **A crash on notes with very many sentences**, from spreading the sentence lengths into
  `Math.max`.

### Changed

- **Overlap resolution is no longer quadratic.** Analysis of a 300,000-character note is
  measurably faster; the output is unchanged, and a 4,000-case differential test pins the new
  sweep to the old pairwise scan.
- **The note-size limit tops out at 400,000 characters**, not a million. A million measured at
  roughly 2.4 seconds of blocked main thread per typing pause, and the old setting text framed
  raising it as the safe choice.
- Every tier gate now asks `featureGates.mjs` instead of reading the entitlement directly, so
  the file that calls itself the single source of truth for what is free actually is one.

## [1.0.2] - 2026-07-25

### Changed

- The purchase link points at a dedicated Buy Me a Coffee product page, so sales are
  attributable to this plugin rather than to the shared profile.

## [1.0.1] - 2026-07-13

### Fixed

- **One statement per stretch of prose.** Rules legitimately fire on top of each other —
  `was quickly written` is a passive span with an adverb inside it, and the de-slop phrase
  `not just thorough, it's` contains the hedge `just`. Painting both meant two overlapping
  underlines and two tooltips telling the writer two things about the same words. The
  containing mark now wins; a doubled word (a typo, not an opinion) is never swallowed.
- **A pair of em dashes is a parenthetical, not machine prose.** `The report — which was
  late — arrived` is correct English that careful writers type on purpose, and the de-slop
  rule was nagging them for it. The pile-up threshold is now three or more in one sentence.
- **The modal passive is marked quietly.** `This should be flagged` is genuinely passive and
  still marked — but it is also the register of instructions and checklists, which is a large
  part of what lives in a vault, so it renders as a hairline rather than at full weight.

### Changed

- Word lists are split by rule family under `src/core/wordlists/`, each with provenance.
  Tuning one is a product decision, not a code change — `test/wordlist-fixtures.test.mjs`
  now pins concrete sentences to concrete rules in both directions, including the entries
  deliberately left OFF the lists, so a disputed flag is argued in one place.
- `main.ts` and `settings.ts` split up: commands, the status bar, link safety, and the
  settings rendering each moved out of the two files that were becoming god-objects.

### Testing

- The `.test.ts` harness existed but had never been pointed at anything — the `obsidian`
  stub was four lines, so every UI behaviour was defended by comments. It is now a working
  fake DOM, and the settings tab and side panel are tested against the real components:
  Pro rows lock for free users and unlock for Pro, the gating surface is asserted to agree
  with the tier table, sliders coalesce their writes, and the rhythm bars must set
  `--pl-bar-width` as a CSS custom property — the exact bug that shipped in 1.0.0.

## [1.0.0] - 2026-07-13

First release.

### Added

- **Style marks** — live inline highlights for adverbs, passive voice, hedges, weasel
  words, doubled words, clichés, and long sentences. They render as you type and nothing
  is ever written to the note.
- **Readability** — Flesch reading ease and Flesch–Kincaid grade level in the status bar,
  updating live. English only.
- **Sentence-length heat** — tint every sentence by how long it is, so a slab of flat
  prose is visible at a glance.
- **Rhythm map** — a side panel showing sentence length down the note, with flat stretches
  called out. Click a bar to jump to the sentence.
- **De-slop marks (Pro)** — the phrasing tells of machine-generated prose: em-dash
  pile-ups, "it's worth noting", "delve", "a testament to", the "not just X, it's Y"
  construction. A highlighter, never a score — this does not claim to detect AI, and it
  never puts a percentage on your writing.
- **Echo detector (Pro)** — the words and phrases you lean on, and where they cluster.
- **Revision delta (Pro)** — grade, passive count, and hedge count now versus when you
  opened the note.
- **Focus mode (Pro)** — dim everything except the sentence under the cursor.
- Offline Ed25519 license verification. No account, no server, no network request, ever.

### Notes

- Marks never fire inside code fences, inline code, math, frontmatter, URLs, wikilinks,
  headings, or table rows.
- Passive-voice detection is a heuristic, not a parser. It is deliberately conservative:
  a missed passive is better than a false accusation on correct prose. Right-click any
  word to stop marking it.

[1.1.2]: https://github.com/israerusan/prose-lens/releases/tag/1.1.2
[1.1.1]: https://github.com/israerusan/prose-lens/releases/tag/1.1.1
[1.1.0]: https://github.com/israerusan/prose-lens/releases/tag/1.1.0
[1.0.2]: https://github.com/israerusan/prose-lens/releases/tag/1.0.2
[1.0.1]: https://github.com/israerusan/prose-lens/releases/tag/1.0.1
[1.0.0]: https://github.com/israerusan/prose-lens/releases/tag/1.0.0
