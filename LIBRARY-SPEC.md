# Choosing files without folder + regex (draft 2, 2026-12-05; built, see section 6)

Draft 2 holds the user's decisions on draft 1's questions (section 6). It answers the direction in
audits/2026-12-04-combined.md section 7:
- people get one library folder they arrange however they like;
- a layer is not limited to one folder;
- the whole flow happens in the Studio: find files by searching, listen, then pick. Pre-sorting files into
  category folders is no longer needed.

## 1. How it works today

- A layer has one `folder` (a category under the library root, e.g. `nec`). Each set's `files` are regexes matched
  against the names in that folder. `include` adds exact names, and `exclude` leaves names out.
- Counts across the 56 Dead Space layers: 111 sets, 136 patterns, 11 includes, 138 excludes (almost all of them
  duplicates left out by `npm run exclude-duplicates`). Six music layers use a `stemFiles` template with `{n}`.
- The engine lists the folder, sorts the names and filters them. The sorted order decides which file an index or a
  shuffle picks, so a file added to the folder can change what plays at (seed, T).
- Measurements (length, loudness) are cached per folder, by file name and size + mtime (`cache/files-<folder>.json`).
- Packs copy `audio/<folder>/<file>` for the files the layers use.

What breaks under the new direction:
- Moving or renaming a file silently drops it from its layer (the regex no longer matches, or it's in another folder).
- A set can't mix files from two folders, so the user must copy files and create duplicates.
- Regexes are hard to read and edit (`cfs_(sup_)?slasher_roar_0\d\.exa\.ogg`).

## 2. Design

### 2.1 The library

- The library root stays `Music/Amb Cats`. `To Sort` (22,074 files, the unsorted pool) now lives inside it (moved
  2026-12-05), alongside the old category folders and `bin`.
- **`bin` is reachable but left out by default:** searches cover the whole library except `bin`. Searching inside
  `bin` (or ticking "include bin") reaches it.

### 2.2 A file is a library path plus a fingerprint

- **Path:** relative to the library root with forward slashes, e.g. `nec/cfs_slasher_snarl_01.exa.ogg` or
  `To Sort/roar 3.ogg`.
- **Fingerprint:** a quick content hash: size plus SHA-1 of the first and last 64 KB. A move or rename keeps the
  bytes, so the fingerprint finds the file again. It costs milliseconds per file.
- **Library index** (cache, per machine): path → { fingerprint, size, mtime, duration, loudness }. It replaces the
  per-folder measurement stores. Measurements are keyed by fingerprint, so a moved file isn't measured again.
  The index refreshes by size + mtime, so only new or changed files are read.

### 2.3 A set holds an explicit file list

```json
"sets": {
  "roar": {
    "files": [
      { "path": "nec/cfs_slasher_roar_01.exa.ogg", "id": "9f2c41…" },
      { "path": "nec/cfs_sup_slasher_roar_01.exa.ogg", "id": "77ab0e…" }
    ]
  }
}
```

- The list order is the order the engine sees, so a file added elsewhere in the library never shifts the picks. That
  makes determinism stronger than today.
- `id` is the fingerprint. The engine reads only `path`; the Studio and the loader use `id` to find moved files.
- A set can list files from any folders, and a file can be in any number of sets and layers (as now).
- No match rules or regexes. `include` and `exclude` go away: a file is either in the list or it isn't.
- Layer `folder` goes away. (The New-layer dialog loses its folder dropdown, which also closes audit item 5.8.)

### 2.4 Missing and renamed files

When a listed path isn't found, there's always a warning (a check on the layer and a count in the layer list):
- **Renamed or moved:** its `id` is found at another path in the index. The warning says "3 files moved", the layer
  keeps playing them from the new path, and one click writes the new paths (a draft edit, undoable).
- **Gone:** the id isn't found anywhere. The layer plays the rest. The warning lists the files, with **Locate**
  (pick the file in the library) or **Remove from set**.
- **Changed:** the bytes changed at the same path (a new fingerprint). It's taken as the same file and measured
  again, as the spec's normalisation rule already asks.

### 2.5 The Studio can change the library

For now the Studio moves, renames and creates folders on disk. A move updates every layer that lists the file, in
one undoable step. (Referencing files without touching them can come later, with multiple soundscapes and
streaming in the app.)
- Nothing is ever deleted. "Reject" moves a file into `bin`.
- Importing files (drag-drop into a folder) checks each one against the index:
  - **exact** (same fingerprint): "already in the library at …": skip, or keep both;
  - **probable copy** (the `duplicates.js` similarity, correlation ≥ 0.95): a warning with an A/B listen.

### 2.6 Stems

`stemFiles` becomes a list of pieces, each an ordered list of its stems:

```json
"pieces": [
  { "name": "Ch03 Hold", "stems": ["mus/01. Ch03 Hold 01.mp3", "mus/01. Ch03 Hold 02.mp3", "…"] }
]
```

This keeps the rule that stems stay with their own piece. The Studio shows pieces as rows, with ▶ per stem (as now).

### 2.7 The phone

Unchanged. Layers aren't edited on the phone: it plays packs and logs marks for review. Packs keep copying only the
files the layers use. They copy by library path (`audio/<path>`) instead of `audio/<folder>/<file>`, and the manifest
lists each file's fingerprint.

## 3. Migration

- A script (`npm run migrate-files`) expands every set's patterns, includes and excludes into the explicit list the
  engine resolves *today* (same order: sorted names), and writes ids from the index.
- **Check, as with the presets:** for every layer, the old and new configs must resolve to identical file lists, and
  the 56-layers-alone sweep plus two 30-min mix windows must render identically.
- Old packs and marks are untouched (packs carry their own config), so `npm run replay` keeps working.

## 4. Studio changes

- **Library drawer:**
  - a folder tree of the library;
  - a text search under the selected folder, or the whole library (both leave out `bin` unless it's chosen);
  - results you can listen through, shortlist, and add to a set or turn into a new layer;
  - an "in layers" column;
  - move, rename, new folder, reject (to `bin`), import.
- **Set → Files tab:** the list (name, folder, length, ▶, moved/missing state) with remove, and "Add from Library".
- **New layer:** name + files (from a shortlist, or empty). No folder choice.
- **Duplicates:** shown where a file is imported or added, not only via `npm run duplicates`.

## 5. Order of work

1. Library index + fingerprints; measurements keyed by fingerprint; `bin` excluded by default. No config change yet.
   (Tests: moves keep measurements; the index matches today's per-folder stores.)
2. The engine and the loader accept `files` as path entries next to the old regex form. Moved / missing resolution
   and warnings.
3. Migration script + the identical-render check; the Dead Space project migrated in one commit; the old form
   removed.
4. Studio: Library search and tree, Files tab, New-layer without folder.
5. Studio: move / rename / reject / import, with duplicate checks.
6. Packs by path + manifest fingerprints.

## 6. Built (2026-12-05)

All six steps are in. Where the build differs from the draft above:
- **Ids live in `files.json`** (project folder, path → id), not inside each set entry. Sets stay plain lists of
  paths, so hand edits stay simple. The Studio's save fills in ids for new paths and drops unused ones. A Studio move
  carries the ids over to the new paths.
- **Stems** stay four sets (`0`–`3`) with explicit lists. Pieces are still paired by name (the piece key now uses only
  the file name). There's no separate `pieces` structure.
- **Measurements** are kept by library path (`cache/files-library.json`). Values measured by the older per-folder stores
  are reused, and a Studio move carries them over. A file moved outside the Studio is measured again once.
- **"Probable copy" on import** compares length (±0.05 s) and loudness (±1 LU) against files already measured. The
  waveform comparison stays in `npm run duplicates`.
- **Engine:** the compiled form of a path-list layer is `fileList: true`, `category: ''`. The old regex form still
  compiles (old packs, `config.legacy.js`), but project JSON no longer accepts `folder`, `include`, `exclude` or
  `stemFiles`.
- **Migration result:** 57 layers, 1,082 files. Each layer resolved to the same files, lengths and loudness, and the
  full mix planned the same 11,971 sounds over two 30-min windows.
- **The classic UI (`/classic/`) is retired.** Its file and library panels used the removed folder routes. The server
  now serves only the built Studio (`npm run studio:build`).

## 7. Decisions (user, 2026-12-05)

- Match rules dropped: a simple text search under a folder (or the whole library) is enough. Files are picked after
  hearing them.
- Files no longer found always warn; renames are detected.
- `bin` stays reachable, but default and general searches leave it out.
- The phone stays as it is: packs and marks for review only. Layers aren't changed on the phone.
- `To Sort` moved into the library and is searchable. The whole flow happens in the app, so pre-sorting into
  category folders is no longer needed.
- The Studio may change library files (move, rename) for now.
