# CLAUDE.md — Tags

Tag-specific guidance, split out of the root `CLAUDE.md`. Read that first for the overall picture.

## Tag search (SPECS §7)

- Tags are first-class. `tags` rows are canonical concepts (one label per concept); `tag_aliases` rows are all the recognized forms (lemmas) that resolve to a tag.
- **The dropdown shows only `tags.label`** — alias matches are silent. Typing `том` returns `Помидор` because `томат` is an alias, but the user never sees the word `томат` in the dropdown.
- All normalization (lowercase, NFC, ё→е, `Intl.Segmenter` word split, `PorterStemmerRu` stem) goes through **one** module: `src/main/tags/normalize.ts`. Do not duplicate this logic — every code path that handles Russian text for matching must call it.
- Multi-word ingredients (`оливковое масло`, `болгарский перец`) are stored as space-joined stems in `tag_aliases.lemma`. The ingest matcher scans 1–3-token sliding windows over the stemmed recipe text.
- **Photo tags come from Gemini, not the matcher.** `resolve.ts` turns its products into tag ids: label (case and ё ignored), then stem set regardless of word order against the enabled stem aliases of all tags, then one `/synonyms` call for the leftovers, then a new `kind='ingredient'`, `source='user'` tag. A product that lands on a disabled tag is dropped; a tag of another kind is reused. A synonym becomes an alias only if no tag already owns that lemma. These tags and aliases are ordinary `user` rows, so web matching uses them too. Photos get no dish-type or cuisine tags until the classification stage.
- Web save tags `machineTagText(title, text)`, `machineTagText(title, text)`, and write through `applyMachineTags` (both in `apply.ts`): it replaces the `source='ocr'` rows (machine-extracted, web recipes included), skips suppressed tags and keeps user rows.
- **No FTS5 in v1.** `recipes.text` is retained for display and the v2 free-text feature.
