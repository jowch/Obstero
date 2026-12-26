<p align="center">
  <img src="https://raw.githubusercontent.com/jowch/Zite/main/docs/images/logo.svg" width="96" height="96" alt="Zite logo: an orange kite on a string">
</p>

<h1 align="center">Zite</h1>

<p align="center">Zotero citations you can copy into Google Docs or Word.</p>

Draft in Obsidian, cite as you write, and hand the draft to Google Docs or Word with live Zotero citations. Zite searches your Zotero libraries from inside a note, shows citations as numbered references with a bibliography, and copies the note so Zotero can format and renumber everything in the document. It talks to Zotero directly, so it needs no Better BibTeX, no `.bib` export and no citekeys.

## See it in action

### Cite as you type

<p align="center">
  <img src="https://raw.githubusercontent.com/jowch/Zite/main/docs/images/picker.png" alt="Typing &quot;attention&quot; in the Cite picker lists matching Zotero items">
  <br>
  <em>Type a few words to find a paper in Zotero, then press Enter to cite it.</em>
</p>

### Hover for the reference

<p align="center">
  <img src="https://raw.githubusercontent.com/jowch/Zite/main/docs/images/hover.png" alt="Hovering a citation shows the formatted reference and the cited highlight">
  <br>
  <em>Hover a citation to see the full reference and, for a highlight, the passage you cited.</em>
</p>

### Paste into Google Docs

<p align="center">
  <img src="https://raw.githubusercontent.com/jowch/Zite/main/docs/images/docs-paste.gif" alt="Pasting a note into Google Docs, choosing Zotero → Refresh, then clicking a citation to show Edit with Zotero">
  <br>
  <em>Paste into Google Docs and choose Zotero → Refresh: your citations become live Zotero citations in the document's style, which you can click to edit with Zotero.</em>
</p>

## Features

- **Cite as you type.** Search every Zotero library you have, personal and group, by any words from the title, authors, journal and year, such as `vaswani attention 2017`. Run **Cite** from the command palette, or type `/cite` with the Slash commands core plugin on.
- **Cite a highlight.** Search the text and comments of your PDF highlights and cite the paper with a link to that highlight. Hovering shows the quote (or, for an image annotation, the picture once Zotero has drawn it), and clicking opens the PDF in Zotero at that spot.
- **References and a bibliography** in reading view and live preview: numbered in brackets, parentheses or superscript, or in any citation style's own form, such as Nature, APA or IEEE. Any style from [zotero.org/styles](https://www.zotero.org/styles) should work; Zotero downloads it when it's needed.
- **Copy with citations** into Google Docs or Word. Choose Zotero → Refresh in the document and the citations become live Zotero citations in your document's style. Tested on macOS; see [Limitations](#limitations).
- **Plain Markdown in your notes.** A citation is an ordinary link, such as `[Vaswani, NeurIPS, 2017](zotero://select/library/items/ABCD1234)`. Nothing else is written to the note: no numbers, no frontmatter, no companion files. Without the plugin, the note still reads well and the link still opens Zotero.

## Requirements

- Obsidian 1.15 or later, on desktop or mobile.
- On desktop: Zotero 7 or later should work (Zotero 10 and 11 have been tested, Zotero 11 only on Linux so far), running on the same computer, with its local API turned on (see below).
- On a phone or tablet: a library synced to zotero.org, and **Sign in with Zotero** (or an API key) in Zite's settings.
- For Copy with citations: the Zotero Connector in your browser for Google Docs, or Zotero's Word add-in for Word (also for Export to Word).

## Install

Zite is in Obsidian's [community plugin directory](https://community.obsidian.md/plugins/zite).

1. In Obsidian, open Settings → Community plugins. If Restricted mode is on, turn it off.
2. Click **Browse**, search for "Zite" and click **Install**.
3. Click **Enable**.

## Set up Zotero

1. In Zotero, open Settings → Advanced and turn on **Allow other applications on this computer to communicate with Zotero**.
2. Keep Zotero open while you work. If it's closed, "Zotero offline" appears in Obsidian's status bar, and citations come back on their own once Zotero is running again. To keep working while Zotero is closed, add a Zotero API key (see below).
3. The first time you click a citation, Obsidian asks whether to open `zotero://` links. Tick "Always open zotero:// links".

### Optional: read your library from zotero.org when Zotero is closed

If you sync your library with zotero.org, Zite can read it through Zotero's web API whenever the Zotero app isn't running. The easiest way is **Sign in with Zotero** in Zite's settings: approve Zite on zotero.org, and your browser sends the new read-only key back to Obsidian. Or [create an API key](https://www.zotero.org/settings/keys/new) with **Allow library access** on (read-only is enough) and read access to any groups you cite from, and paste it into **Zotero API key** in Zite's settings. Either way, Obsidian keeps it in its secret storage on this device, not in Zite's settings file. While Zite reads from the web, "Zotero web" shows in the status bar, and Zite goes back to the app once it's running. Changes you make in Zotero show up only after Zotero syncs. To always read from the web, set **Read Zotero from** to **Zotero web only**.

## Commands

| Command | What it does |
| --- | --- |
| **Cite (insert citation)** | Search your libraries and insert a citation at the cursor. Press Tab in the picker to search highlights instead. |
| **Cite highlight (insert citation of a Zotero annotation)** | Search your PDF highlights, notes and image annotations, and cite one. |
| **Copy with citations** | Copy the note for Google Docs or Word, with live Zotero citations. Then choose Zotero → Refresh in the document. The copy has no bibliography; add one with Zotero → Add/Edit Bibliography if the document doesn't have one. |
| **Copy for a new Google Doc (Zotero transfer format)** | If Copy with citations doesn't paste correctly: paste this into a new, empty Google Doc, then choose Zotero → Refresh. |
| **Export to Word (.docx)** | Save the note as a Word document next to it, with live Zotero citations and a bibliography. Open it in Word on a computer, then choose Zotero → Refresh. On iPhone and iPad, and on Android with Obsidian 1.16 or later, the share sheet opens instead, so you can save or send the file. An earlier export is kept, not replaced. Images, PDFs, audio, video and web pages are left out. |
| **Copy Zotero item key** | Copy the key of the citation at the cursor, to paste into Zotero → Add/Edit Citation in a document that already uses Zotero. |
| **Reload citations from Zotero** | Clear the search copy and every reference, and fetch them again. Edits made in Zotero normally arrive on their own; use this if something looks out of date. |

Links separated only by spaces form one citation, such as `[1, 2]`. Right-click a citation number for its item key and, for highlights, each highlight it cites. Each entry in the bibliography has buttons to copy its formatted reference and its item key.

## Settings

| Setting | Default | |
| --- | --- | --- |
| Citation display | Brackets | `[1]`, `(1)`, superscript ¹, or **Match citation style**: the style's own form, such as `(Vaswani et al., 2017)` in APA or a superscript number in Nature. |
| Citation style | Nature | A list of common styles, or **Custom…** for any style ID from [zotero.org/styles](https://www.zotero.org/styles). |
| Bibliography heading | References | |
| Include bibliography in export | On | For **Export to Word** and **Copy for a new Google Doc**. |
| Page numbers from highlights | Off | Citations of a highlight show its page, such as `[1, p. 12]`, and pass it to Zotero when you copy or export. |
| Show image highlights | On | Show an image annotation's picture on hover. Off means Zite reads no files outside your vault. |
| Zotero data directory | `~/Zotero` | Where image annotations are read from. Match Zotero's Settings → Advanced → Files and Folders. |
| Read Zotero from | Zotero app, else the web | The Zotero app on this computer, your synced library on zotero.org, or the app with the web as a fallback when it's closed. The web needs an API key. |
| Sign in with Zotero | | Opens zotero.org to create a read-only key for this device. A key you pick in **Zotero API key** takes its place. |
| Zotero API key | None | A read-only key from **Sign in with Zotero** or [zotero.org/settings/keys](https://www.zotero.org/settings/keys), kept in Obsidian's secret storage. |

## Network use and files outside your vault

- **Network:** Zite talks to Zotero's local API at `http://localhost:23119`, on your own computer, to search your libraries and format citations. Only if you add a Zotero API key does it also read your library from Zotero's web API at `https://api.zotero.org`, sending the key with each request, when the Zotero app isn't running, and for formatted references for a short while after Zotero starts or stalls (or always, with **Zotero web only**). While reading from the web it also downloads your citation style's file from `https://www.zotero.org/styles/` once per session, to tell whether it's a footnote style. **Sign in with Zotero** talks to `https://www.zotero.org/oauth` only when you click it, to create your key. It sends nothing else over the internet and has no telemetry. A bibliography entry's Article link (its DOI or URL) opens in your browser only when you click it. Zotero itself downloads a citation style it doesn't have from zotero.org: Zotero 10 installs it the first time, and Zotero 11 keeps only a temporary copy and downloads it again as needed.
- **Stored on this device:** to search as you type, Zite keeps a copy of your libraries' titles, authors, journals and years, and the text, comments, tags and pages of your highlights, in Obsidian's own storage (IndexedDB) on this device. It's outside your vault, so a synced vault doesn't carry it; **Reload citations from Zotero** clears and refills it.
- **Files shared from a phone or tablet:** Export to Word puts the file for the share sheet in Zite's plugin folder, inside your vault. Zite deletes it the next time it starts, once the file is a day old.
- **Files outside your vault:** to show image annotations, Zite reads the picture Zotero saved for that annotation in its data directory (`~/Zotero/cache/` by default). Zotero's local API doesn't serve these pictures, so Zite reads Zotero's copy. It reads nothing else there and writes nothing. Turn off **Show image highlights** and it reads no files outside your vault.
- **macOS clipboard:** on macOS, **Copy with citations** also adds copies of the note in the forms Safari and Firefox read. Obsidian can't add those forms to the clipboard itself, so Zite runs the system's `osascript` and hands it the data directly; it writes no files. It leaves the clipboard alone if its text has changed since Zite's copy.

## Limitations

- Zotero needs to be open, unless you add a Zotero API key so Zite can read your synced library from zotero.org. Without either, citations still show their numbers, and hover cards and the bibliography show short references saved on this device until Zotero is back.
- On a phone or tablet, Zite reads only from zotero.org. Image highlights show only on desktop. Tried on iPhone; not yet on Android, and Copy with citations hasn't been tried on mobile.
- Obsidian's **Export to PDF** prints citations as their link text, with no numbers or bibliography. Copy with citations into a document instead.
- Used day to day only on macOS. CI also runs it on Linux and Windows. See Known limitations for what should work elsewhere.

See [Known limitations](https://github.com/jowch/Zite/blob/main/docs/known-limitations.md) for more, mostly about highlights and pasting into Google Docs.

## Contributing and license

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](https://github.com/jowch/Zite/blob/main/CONTRIBUTING.md) to build Zite from source. Zite is [MIT licensed](https://github.com/jowch/Zite/blob/main/LICENSE).
