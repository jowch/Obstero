# Changelog

All notable changes to Zite are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each pull request that changes what users see or do adds a line under **Unreleased**, written for users rather than as a commit summary.

## [Unreleased]

## [0.3.0] - 2026-12-26

### Added

- On macOS, **Copy with citations** now pastes into Google Docs in Firefox with live Zotero citations, as it already did in Chrome and Safari. Firefox on Windows and Linux still gets only the text and formatting. ([#48])
- Each entry in **References** has a **Reference** button that copies the formatted reference in your citation style, italics and bold included, without its number. It appears once Zotero has formatted the entry. ([#56])
- **Export to Word (.docx)** command: saves the note as a Word document next to it, tables included, with live Zotero citations and a bibliography. Open it in Word and choose Zotero → Refresh to format them in your citation style. On iPhone and iPad, and on Android with Obsidian 1.16 or later, the share sheet opens instead, so you can save or send the file. Exporting again never replaces an earlier file. Images, PDFs, audio, video and web pages are left out, and the message afterwards counts them. ([#60], [#69])

### Changed

- **References** numbers its entries `1.`, `2.` whatever the **Citation display**, instead of repeating the brackets or parentheses. **Match citation style** uses the number format of the style's own reference list, such as `[1]` in IEEE and `(1)` in ACS; before, it guessed from the in-text citation, which was wrong for styles such as Vancouver. ([#71])
- The **Copy key** button in **References** is now called **Item key** and has a copy icon, like the **Reference** button, and still copies the Zotero item key. Both look like the **Article** and **Zotero** links beside them. ([#56], [#58])
- The **Citation display** option that follows your citation style is now called **Match citation style**. It used to show `(Lee et al., 2019)` as its example whatever the style, even for numbered ones such as Nature. ([#59])
- When Zotero can't be reached (offline on your phone, say), **References** shows a short reference for each paper from the copy of your library kept on this device, such as "Watson, Crick. Molecular Structure of Nucleic Acids. Nature (1953).", instead of "could not load from Zotero". One quiet line under the heading says Zotero isn't answering and these are saved references, in place of a red error (an error you need to fix, such as a refused API key, stays red, even when the Zotero app is closed; [#51]), a citation's tooltip says so too, and the entries switch to your citation style once Zotero answers. The same short references stand in for a moment while entries load. Papers the copy doesn't hold still show their link text. ([#49])

### Removed

- **Copy for a new Google Doc (Zotero transfer format)**. Use **Copy with citations**, which pastes into any Google Doc, new or existing. It doesn't add a bibliography; add one in the Doc with Zotero → Add/Edit Bibliography. ([#72])
- **Export to Google Docs (file for a new Doc)**. To get a note into Google Docs, use **Copy with citations**. ([#60])

### Fixed

- **References** no longer shows each entry's number twice in styles that write it into the reference itself, such as AIP and Nucleic Acids Research ("2. 1. Kim T…"). The **Reference** button no longer copies that number either. ([#71])
- **Copy with citations** says how many images, PDFs, audio files, videos and web pages it left out. Before, these went missing without a word, and an embedded PDF left the text "of 0" in the copy. ([#64])
- **Copy with citations** copies an equation as its TeX, such as `$\frac{a}{b}$`, instead of its loose symbols (`ab`). A list item with no text, or one that starts with code, now counts in a numbered list. Tasks keep their checkboxes (☑ or ☐), footnotes no longer end in a stray arrow, and email links stay links in Google Docs. ([#60])
- Picking a citation style that Zotero doesn't have yet, such as Cell, no longer shows an error and short references in a note that cites several papers. Zotero 10 downloads the style the first time it's used, and Zite now asks for one paper before the rest so that the download can finish. ([#74])
- Opening a note with no network no longer flashes a red "Could not reach Zotero" error before the saved short references appear. While Zite is still reading its saved copy at startup, entries show as loading, for up to 10 seconds. ([#53])
- One citation from a group library your Zotero can't read no longer stops **Copy with citations** for the whole note. The rest is copied, and the notice names what was left out. In a long note, references that did load now show even when others fail. ([#57])
- A paper or highlight that reaches Zotero after you open a note no longer stays "(not found in Zotero)", and edits made in Zotero, such as a corrected title, now reach your notes. Zite looks for changes when you return to Obsidian or open a note. Before, both needed **Reload citations from Zotero**. ([#57])
- When Zotero comes back, **References** stops saying Zotero can't be reached as soon as the status bar clears, and shows its entries loading. Before, the old error stayed up until the entries arrived, which can take half a minute just after Zotero starts. ([#50])
- On a Mac, **Copy with citations** no longer sometimes warns that citations won't link in Safari and Firefox. Zite could look at the clipboard before the copy had reached it, most often on the first copy after opening Obsidian, and then leave out what those browsers need. ([#55])
- With Zotero 11, papers dated BCE no longer get link text with a negative year, such as "Plato, -399"; it reads "Plato, 399 BCE". ([#54])
- Citations after a code block in a list, callout or quote are no longer lost. When the block opened on the item's own line ("1. ```"), Zite took the rest of the note for code: later citations showed as plain link text, and **Copy with citations** left them unlinked without a warning. A line starting with inline code in three backticks no longer does this either. ([#61])
- **Copy with citations** keeps superscripts and subscripts when you paste into Google Docs. Before, `10<sup>6</sup>` arrived as 106. ([#62])
- A code block in a list no longer throws off the numbering when you paste **Copy with citations** into Word. Its lines got numbers of their own, or it left an empty item, so later items were numbered too high. ([#67])
- Citations in callouts show their numbers in live preview too, not their link text. ([#63])
- Editing a table cell that holds a citation no longer opens a small **References** list inside the cell, or numbers the citation as if the cell were a note of its own. ([#65])
- On iPhones and iPads with iOS 16.3 or older, the **Cite** picker finds your papers. Zite used something those versions can't read, so its copy of your library stayed empty. ([#73])
- **Copy with citations** and **Export to Word** no longer drop the start of a note whose properties are empty, or that has a line (`---`) right below its properties, when another `---` comes later. ([#73])
- **Copy with citations** and **Export to Word** keep the list item or heading that starts with a citation Zotero doesn't have. Before, the item could lose its bullet, or the line above it could turn into a heading. ([#73])
- A stray backtick, such as "5` end", no longer hides citations up to the next one in another bullet point, and neither does an escaped one (``\` ``). Those citations showed as plain links and went out unlinked. ([#73])
- The **Article** link works for DOIs that contain `#` or `?`, as some older Wiley ones do, and for DOIs saved as an already encoded web address. ([#73])
- With page numbers from highlights on, choosing **Reload citations from Zotero** during a copy or export no longer leaves its citations out. A paper you edit twice in quick succession in Zotero no longer keeps showing the first edit. ([#73])
- When Zotero can't load your citation style, the error says what to do. In Zotero 11 this can happen offline with a style you haven't installed in Zotero, such as Science or Cell, because Zotero 11 no longer installs the styles Zite asks for. ([#54])

## [0.2.0] - 2026-12-21

### Added

- Zite runs on phones and tablets. There it reads your library from zotero.org, so sign in with Zotero (or add an API key) in its settings. Each device keeps its own sign-in, so signing in or out on your phone doesn't change your computer's, even in a synced vault. Image highlights come from the Zotero app's files, so they show only on desktop. ([#43])
- Zite can read your synced library from zotero.org when the Zotero app isn't running. Add a read-only Zotero API key in the new **Zotero connection** settings; Obsidian keeps it in its secret storage. "Zotero web" shows in the status bar while Zite reads from the web, and it goes back to the app once it's open. **Read Zotero from** can also be set to the app only or the web only. ([#34])
- **Sign in with Zotero** in Zite's settings creates that read-only key for you: approve Zite on zotero.org and the browser hands the key back to Obsidian, with nothing to copy or paste. ([#36])
- Both pickers search a copy of your libraries kept on this device, so results show as you type even with a big library or while Zotero is closed, and a restart doesn't load everything again. Zite fills it from the Zotero app in seconds (from zotero.org if the app has never run), then fetches only what changed. Highlight search now also matches the highlight's tags and the paper's title, authors and journal. **Reload citations from Zotero** clears and refills it. ([#39])
- When the Zotero app closes, the search copy keeps up from zotero.org, fetching only what changed. Edits the app hasn't uploaded yet are kept. ([#40])
- **Sign out** replaces **Sign in again** once you're signed in with Zotero. It revokes Zite's key on zotero.org and removes it from this device, and **Sign in** comes back. With a key you pasted yourself, the sign-in button is hidden. ([#42])

### Fixed

- The **Copy key** button on bibliography entries no longer uses the CSS `all` property, which Obsidian's directory review disallows. It looks the same as before. ([#31])
- Reading view no longer shows a second **References** list. One could be left behind after updating or reloading Zite, after a change to the citation display, or after editing near the end of a note, and switching from live preview back to reading view could still show "(loading…)". ([#33])
- Papers with a PDF or notes in Zotero no longer sometimes show "(not found in Zotero)" when the Zotero app is running. Zotero sent the paper's attachments along with it, and they could push the paper itself out of the answer. ([#45])
- Live preview no longer keeps showing "(loading…)" in the bibliography after you switch to it from reading view. A reference that finished loading while reading view was showing didn't reach live preview. ([#37])

## [0.1.1] - 2026-12-19

### Fixed

- Words that Zotero marks as small caps in a title now show in small caps in the Cite picker. A missing brace in `styles.css` broke that style, and Obsidian's directory review flagged the stylesheet as invalid. ([#30])

## [0.1.0] - 2026-12-19

The first release.

### Added

- **Cite (insert citation)** command: search your personal and group Zotero libraries and insert a citation as a readable Markdown link, such as `[Lee, Nat Commun, 2019](zotero://select/library/items/UJJS8NPL)`. Nothing else is written to the note. ([#1])
- The picker searches an in-memory index of your libraries, loaded once in the background and refreshed each time the picker opens, so results appear as you type. Words match in any order across title, authors, journal and year. ([#4])
- By default, citations render as numbers in reading view and live preview, numbered by first appearance, with the formatted reference on hover and a link that selects the item in Zotero. Adjacent links form one citation, such as `[1, 2]`, and runs of three or more collapse to a range, such as `[1–3]`. ([#1])
- A bibliography at the bottom of each note, under a heading you can set (References by default), rendered only, never written to the file. ([#1])
- Bibliography entries link to the **Article** (its DOI, or its web URL when it has no DOI) and to the item in **Zotero**. Hovering the Article link shows the full DOI or URL. ([#8])
- **Citation display** setting: brackets `[1]`, parentheses `(1)`, superscript ¹, or the citation style's own in-text form, including author-date styles such as `(Lee et al., 2019)`. Author-date styles get an unnumbered bibliography, sorted alphabetically. ([#10])
- **Citation style** setting: a list of common styles, or **Custom…** for any style ID from zotero.org/styles. The default is Nature. ([#1], [#10])
- **Copy with citations** command: copies the note so it pastes anywhere in a Google Doc, new or existing, in Chrome or Safari, with live Zotero citations. The same copy pastes into a Word document, where each citation arrives as a Zotero field (tested on macOS). Headings, bold, italics, code, links, lists and quotes come through as Docs formatting. Choose Zotero → Refresh afterwards, in either app, to format and number the citations. In Google Docs it relies on Google Docs' undocumented clipboard format; the two transfer-format commands remain as fallbacks. ([#14], [#16], [#18])
- **Export to Google Docs** command: writes `<note> (Google Docs).html`, in Zotero's transfer format, next to the note. Upload it to Google Drive, open it in Google Docs and choose Zotero → Refresh to get live Zotero citations and a bibliography. ([#1])
- **Copy for Google Docs (Zotero transfer)** command: puts the same transfer document on the clipboard, to paste into a new, empty Google Doc. ([#13])
- **Include bibliography in export** setting (on by default), to export only the citations. ([#12])
- **Copy Zotero item key** command and right-click menu item, to cite the same item in a Google Doc or Word file that already uses Zotero by pasting the key into Zotero → Add/Edit Citation. ([#9])
- A **Copy key** button on each bibliography entry. ([#11])
- A "Zotero offline" status bar indicator, shown only while Zotero can't be reached. The plugin checks again in the background with a growing delay, and when Zotero comes back it reloads only the citations that failed. ([#6])
- Requests that Zotero doesn't answer, which can happen just after it starts, time out and are retried, so citations come back on their own after a Zotero restart. ([#7])
- **Reload citations from Zotero** command. ([#1])
- Citations of Zotero highlights and other annotations. **Cite highlight**, or Tab in the Cite picker, searches the text and comments of your annotations. The citation cites the annotation's item, so numbering, the bibliography and exports treat it like any other citation of that item. Hovering shows the highlighted text, its comment and page, or the image for an image annotation; clicking opens the PDF in Zotero at the highlight. ([#20])
- **Page numbers from highlights** setting (off by default): citations of highlights show the page in the note and pass it to Zotero in Copy with citations and the Google Docs export. ([#20])
- Zite's settings now appear in the search box of Obsidian's Settings window. ([#22])
- **Show image highlights** setting (on by default): turn it off and the plugin reads no files outside your vault. ([#23])
- Release files carry a signed build provenance attestation, so you can check that a downloaded `main.js`, `manifest.json` or `styles.css` was built by GitHub Actions from this repository: `gh attestation verify main.js --repo jowch/Zite`. ([#26])

### Changed

These matter only if you installed a development build.

- The plugin is now called Zite (formerly Obstero, Zotsidian, then Simple Zotero), with plugin ID `zite`, and the repository moved to github.com/jowch/Zite. Obsidian's directory doesn't allow names with parts of "Obsidian" in them. Move the plugin to `.obsidian/plugins/zite/`, and copy `data.json` from the old plugin folder to keep your settings. CSS classes now start with `zite-` instead of `simple-zotero-` (or `zotsidian-`), so update any CSS snippet that styles them. ([#2], [#21], [#24])
- The transfer-format commands are renamed **Copy for a new Google Doc (Zotero transfer format)** and **Export to Google Docs (file for a new Doc)**, and the copy's command ID changed, so re-assign any hotkey you gave it. ([#14])
- **Insert citation** is renamed **Cite (insert citation)**, so typing `/cite` finds it when Obsidian's Slash commands core plugin is on. Its command ID is unchanged, so hotkeys keep working. ([#17])
- **Copy for Google Docs** is now **Copy with citations**. Its command ID is unchanged, so hotkeys keep working. ([#18])
- Copy with citations and the exports cite an item once per citation, even when the citation links it twice, as two highlights of the same paper do. Before, Zotero received the item twice. ([#20])
- The build writes a complete plugin folder to `dist/`. Copy or link that folder, not the repository root. ([#5])
- Requires Obsidian 1.15 or later (was 1.5). ([#22])

### Fixed

- A hover card left open when the plugin is disabled or updated now closes. ([#21])
- Titles with Zotero's rich-text formatting, such as *Balanus amphitrite* or α₂, show in the picker in italics, subscript, superscript, bold or small caps instead of as raw `<i>` and `<sub>` tags with gaps around them. Typing matches the visible words only, so `sub` no longer finds every title with a subscript, and inserted link text never contains tags. ([#19])

[Unreleased]: https://github.com/jowch/Zite/compare/0.3.0...HEAD
[0.3.0]: https://github.com/jowch/Zite/compare/0.2.0...0.3.0
[0.2.0]: https://github.com/jowch/Zite/compare/0.1.1...0.2.0
[0.1.1]: https://github.com/jowch/Zite/compare/0.1.0...0.1.1
[0.1.0]: https://github.com/jowch/Zite/releases/tag/0.1.0
[#1]: https://github.com/jowch/Zite/pull/1
[#2]: https://github.com/jowch/Zite/pull/2
[#4]: https://github.com/jowch/Zite/pull/4
[#5]: https://github.com/jowch/Zite/pull/5
[#6]: https://github.com/jowch/Zite/pull/6
[#7]: https://github.com/jowch/Zite/pull/7
[#8]: https://github.com/jowch/Zite/pull/8
[#9]: https://github.com/jowch/Zite/pull/9
[#10]: https://github.com/jowch/Zite/pull/10
[#11]: https://github.com/jowch/Zite/pull/11
[#12]: https://github.com/jowch/Zite/pull/12
[#13]: https://github.com/jowch/Zite/pull/13
[#14]: https://github.com/jowch/Zite/pull/14
[#16]: https://github.com/jowch/Zite/pull/16
[#17]: https://github.com/jowch/Zite/pull/17
[#18]: https://github.com/jowch/Zite/pull/18
[#19]: https://github.com/jowch/Zite/pull/19
[#20]: https://github.com/jowch/Zite/pull/20
[#21]: https://github.com/jowch/Zite/pull/21
[#22]: https://github.com/jowch/Zite/pull/22
[#23]: https://github.com/jowch/Zite/pull/23
[#24]: https://github.com/jowch/Zite/pull/24
[#26]: https://github.com/jowch/Zite/pull/26
[#30]: https://github.com/jowch/Zite/pull/30
[#31]: https://github.com/jowch/Zite/pull/31
[#33]: https://github.com/jowch/Zite/pull/33
[#39]: https://github.com/jowch/Zite/pull/39
[#40]: https://github.com/jowch/Zite/pull/40
[#42]: https://github.com/jowch/Zite/pull/42
[#36]: https://github.com/jowch/Zite/pull/36
[#34]: https://github.com/jowch/Zite/pull/34
[#37]: https://github.com/jowch/Zite/pull/37
[#43]: https://github.com/jowch/Zite/pull/43
[#45]: https://github.com/jowch/Zite/pull/45
[#49]: https://github.com/jowch/Zite/pull/49
[#50]: https://github.com/jowch/Zite/pull/50
[#48]: https://github.com/jowch/Zite/pull/48
[#51]: https://github.com/jowch/Zite/pull/51
[#55]: https://github.com/jowch/Zite/pull/55
[#53]: https://github.com/jowch/Zite/pull/53
[#59]: https://github.com/jowch/Zite/pull/59
[#61]: https://github.com/jowch/Zite/pull/61
[#62]: https://github.com/jowch/Zite/pull/62
[#63]: https://github.com/jowch/Zite/pull/63
[#64]: https://github.com/jowch/Zite/pull/64
[#65]: https://github.com/jowch/Zite/pull/65
[#67]: https://github.com/jowch/Zite/pull/67
[#58]: https://github.com/jowch/Zite/pull/58
[#57]: https://github.com/jowch/Zite/pull/57
[#56]: https://github.com/jowch/Zite/pull/56
[#54]: https://github.com/jowch/Zite/pull/54
[#60]: https://github.com/jowch/Zite/pull/60
[#69]: https://github.com/jowch/Zite/pull/69
[#71]: https://github.com/jowch/Zite/pull/71
[#72]: https://github.com/jowch/Zite/pull/72
[#73]: https://github.com/jowch/Zite/pull/73
[#74]: https://github.com/jowch/Zite/pull/74
