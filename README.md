<img src="docs/images/logo.svg" width="96" height="96" alt="Zite logo: an orange kite on a string">

# Zite

Zotero citations you can copy into Google Docs or Word.

Draft in Obsidian, cite as you write, and hand the draft to Google Docs or Word with live Zotero citations. Zite searches your Zotero libraries from inside a note, shows citations as numbered references with a bibliography, and copies the note so Zotero can format and renumber everything in the document. It talks to Zotero directly, so it needs no Better BibTeX, no `.bib` export and no citekeys.

![Typing "attention" in the Cite picker lists matching Zotero items](docs/images/picker.png)

![Hovering a citation shows the formatted reference and the cited highlight](docs/images/hover.png)

![Pasting a note into Google Docs and choosing Zotero → Refresh](docs/images/docs-paste.gif)

## Features

- **Cite as you type.** Search every Zotero library you have, personal and group, by any words from the title, authors, journal and year, such as `vaswani attention 2017`. Run **Cite** from the command palette, or type `/cite` with the Slash commands core plugin on.
- **Cite a highlight.** Search the text and comments of your PDF highlights and cite the paper with a link to that highlight. Hovering shows the quote (or the picture, for an image annotation), and clicking opens the PDF in Zotero at that spot.
- **References and a bibliography** in reading view and live preview: numbered in brackets, parentheses or superscript, or in any citation style's own form, such as Nature, APA or IEEE. Any style from [zotero.org/styles](https://www.zotero.org/styles) works; Zotero installs it the first time it's used.
- **Copy with citations** into Google Docs or Word. Choose Zotero → Refresh in the document and the citations become live Zotero citations in your document's style.
- **Plain Markdown in your notes.** A citation is an ordinary link, such as `[Vaswani, NeurIPS, 2017](zotero://select/library/items/ABCD1234)`. Nothing else is written to the note: no numbers, no frontmatter, no companion files. Without the plugin, the note still reads well and the link still opens Zotero.

## Requirements

- Obsidian 1.15 or later, on desktop.
- Zotero 7 or later (tested with Zotero 10), running on the same computer, with its local API turned on (see below).
- For Copy with citations: the Zotero Connector in your browser for Google Docs, or Zotero's Word add-in for Word.

## Install

Zite isn't in Obsidian's community plugin directory yet. Until it is, install it with [BRAT](https://github.com/TfTHacker/obsidian42-brat). **No release has been published yet**, so until the first one is out, neither BRAT nor the manual install below works; build it from source instead (see [Development](#development)).

1. Install and enable BRAT from Settings → Community plugins.
2. Run **BRAT: Add a beta plugin for testing** and enter `https://github.com/jowch/Zite`.
3. Enable Zite under Settings → Community plugins.

To install by hand instead, download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/jowch/Zite/releases/latest) into `<vault>/.obsidian/plugins/zite/`, then enable Zite.

## Set up Zotero

1. In Zotero, open Settings → Advanced and turn on **Allow other applications on this computer to communicate with Zotero**.
2. Keep Zotero open while you work. If it's closed, "Zotero offline" appears in Obsidian's status bar, and citations come back on their own once Zotero is running again.
3. The first time you click a citation, Obsidian asks whether to open `zotero://` links. Tick "Always open zotero:// links".

## Commands

| Command | What it does |
| --- | --- |
| **Cite (insert citation)** | Search your libraries and insert a citation at the cursor. Press Tab in the picker to search highlights instead. |
| **Cite highlight (insert citation of a Zotero annotation)** | Search your PDF highlights, notes and image annotations, and cite one. |
| **Copy with citations** | Copy the note for Google Docs or Word, with live Zotero citations. Then choose Zotero → Refresh in the document. The copy has no bibliography; add one with Zotero → Add/Edit Bibliography if the document doesn't have one. |
| **Copy for a new Google Doc (Zotero transfer format)** | Fallback: copy Zotero's transfer document. Paste it into a new, empty Google Doc, then choose Zotero → Refresh. |
| **Export to Google Docs (file for a new Doc)** | Fallback: write the transfer document to `<note> (Google Docs).html`. Upload it to Google Drive, open it with Google Docs, then choose Zotero → Refresh. |
| **Copy Zotero item key** | Copy the key of the citation at the cursor, to paste into Zotero → Add/Edit Citation in a document that already uses Zotero. |
| **Reload citations from Zotero** | Drop cached entries, for example after editing an item in Zotero. |

Links separated only by spaces form one citation, such as `[1, 2]`. Right-click a citation number for its item key and, for highlights, each highlight it cites.

## Settings

| Setting | Default | |
| --- | --- | --- |
| Citation display | Brackets | `[1]`, `(1)`, superscript ¹, or the citation style's own in-text form, such as `(Vaswani et al., 2017)`. |
| Citation style | Nature | A list of common styles, or **Custom…** for any style ID from [zotero.org/styles](https://www.zotero.org/styles). |
| Bibliography heading | References | |
| Include bibliography in export | On | For the transfer-format copy and export. |
| Page numbers from highlights | Off | Citations of a highlight show its page, such as `[1, p. 12]`, and pass it to Zotero when you copy or export. |
| Show image highlights | On | Show an image annotation's picture on hover. Off means Zite reads no files outside your vault. |
| Zotero data directory | `~/Zotero` | Where image annotations are read from. Match Zotero's Settings → Advanced → Files and Folders. |

## Network use and files outside your vault

- **Network:** Zite talks only to Zotero's local API at `http://localhost:23119`, on your own computer, to search your libraries and format citations. It sends nothing over the internet and has no telemetry. A bibliography entry's Article link (its DOI or URL) opens in your browser only when you click it. Zotero itself downloads and installs a citation style from zotero.org the first time you use one it doesn't have.
- **Files outside your vault:** to show image annotations, Zite reads the picture Zotero saved for that annotation in its data directory (`~/Zotero/cache/` by default). Zotero's local API doesn't serve these pictures, so Zite reads Zotero's copy. It reads nothing else there and writes nothing. Turn off **Show image highlights** and it reads no files outside your vault.
- **macOS clipboard:** on macOS, **Copy with citations** also adds a copy of the note in the form Safari reads. Obsidian can't add that form to the clipboard itself, so Zite runs the system's `osascript` and hands it the data directly; it writes no files. It doesn't touch the clipboard if you've copied something else in the meantime.

## Limitations

- Zotero must be running. Zite doesn't store formatted references in your notes, so with Zotero closed the numbers still show, but hover cards and the bibliography fall back to each citation's link text.
- Desktop only. Zotero's local API isn't reachable from Obsidian on mobile.
- Copy with citations into Google Docs relies on Google Docs' own clipboard format, which Google doesn't document and could change. If it stops working, use the transfer-format copy or export.
- Copy with citations has been tested only on macOS: Google Docs in Chrome and Safari, and Word. Nothing in it is specific to macOS except the extra copy for Safari, so Chrome on Windows and Linux, and Word on Windows, should work, but haven't been tried. Neither has Firefox.
- Citations in embedded notes (`![[Other note]]`) and hover previews show their link text, not numbers.
- Clicking a highlight citation does nothing if the PDF hasn't been downloaded to this computer yet, because Zotero's `zotero://open-pdf` link doesn't fetch synced files. Open the PDF once in Zotero (right-click the citation → **Show item in Zotero**) and the link works from then on.
- An image annotation's picture shows on hover only after Zotero has displayed that PDF's annotations on this computer. Until then the hover says "Image will load after opening the PDF in Zotero."
- Highlights in a standalone PDF, one with no parent item in Zotero, don't appear in the picker, since there's no item for the bibliography to list. In Zotero, right-click the PDF and choose **Retrieve Metadata for PDF** or **Create Parent Item…**, and they become citable.

## Development

```bash
npm install
npm run dev     # rebuilds dist/ on change
npm test        # unit tests
npm run lint    # Obsidian's own lint rules, as its plugin review applies them
```

Link or copy `dist/` to `<vault>/.obsidian/plugins/zite/` to try a build.

To release, set the new version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, move the CHANGELOG's Unreleased entries under it, and push a tag with exactly that version (such as `0.1.0`, without a `v`). The release workflow builds the plugin and creates a draft GitHub release with `main.js`, `manifest.json` and `styles.css`; publish the draft to make it installable.

Each pull request that changes what users see or do adds a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md), written for users.

## License

[MIT](LICENSE)
