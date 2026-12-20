# Known limitations

The details behind the short list in the [README](../README.md#limitations).

## Zotero and platforms

- **Zotero has to be running.** Zite doesn't store formatted references in your notes. With Zotero closed, citations still show their numbers, but hover cards and the bibliography fall back to each citation's link text. "Zotero offline" appears in the status bar, and everything fills in on its own once Zotero is back.
- **Reading from zotero.org.** With an API key, Zite reads your synced library from Zotero's web API while the app is closed. It sees only what Zotero has synced, so a new item or highlight shows up after the next sync. Citation styles installed only in the Zotero app aren't available there; use a style from zotero.org/styles. Image highlights still come from the app's cache folder. The first time Zite fills its search copy from zotero.org (when the app has never run on this computer), a big library takes a minute or two; the picker shows how far it has got and searches what has arrived. While the app is open, each time Zite updates its copy (at startup and when you open a picker) it also checks, at most once a minute, whether the app has zotero.org's latest change, and if so notes zotero.org's version. When the app closes, zotero.org takes over from the last version noted, so it fetches only what changed since. If none was noted (the app's sync is off, it was offline, or it's signed in to another Zotero account than the key's), the copy stays as it was until the app is back. **Reload citations from Zotero** while the app is closed refills from zotero.org instead, and the app refills again when it's back. Rarely, if the app's own sync with zotero.org was cut short just before it closed, a few items it hadn't downloaded yet stay as they were until the app is back.
- **Phones and tablets read from zotero.org only.** Zotero's local API runs on your computer and isn't reachable from Obsidian on a phone or tablet, so there Zite needs an API key and reads your synced library. Image highlights don't show (their pictures are in the desktop app's cache), and Copy with citations relies on desktop Zotero and its Connector or Word add-in. This hasn't been tried on a real device yet, only in Obsidian's mobile emulation.
- **Tested on macOS only.** Copy with citations has been tried with Google Docs in Chrome and Safari, and with Word, all on macOS. Nothing in it is specific to macOS except the extra copy for Safari, so Chrome on Windows and Linux, and Word on Windows, should work, but haven't been tried. Neither has Firefox.
- **Zotero versions.** Zotero 7 is the minimum, since it introduced the local API. Only Zotero 10 has been tested.

## Copying into Google Docs and Word

- **Google Docs' clipboard format is undocumented.** Copy with citations writes the same internal format Google Docs uses for its own copy and paste, which is what lets the Zotero Connector relink citations as you paste. Google could change that format at any time. If pasting stops working, use **Copy for a new Google Doc (Zotero transfer format)** or **Export to Google Docs**.
- **No bibliography in the copy.** Add one in the document with Zotero → Add/Edit Bibliography.

## Highlights

- **A PDF that isn't downloaded won't open.** Clicking a highlight citation does nothing if the PDF hasn't been downloaded to this computer yet, because Zotero's `zotero://open-pdf` link doesn't fetch synced files. Open the PDF once in Zotero (right-click the citation → **Show item in Zotero**) and the link works from then on.
- **Image annotations need Zotero to draw them first.** Zotero's local API doesn't serve annotation pictures, so Zite reads the copy Zotero saves in its cache folder. Zotero writes that copy when it draws the annotation on this computer, for example when you create it or open its PDF. Until then the hover says "Image will load after opening the PDF in Zotero."
- **Highlights in a standalone PDF don't show in the picker.** A PDF with no parent item in Zotero has nothing for the bibliography to list, so its highlights are left out. This happens when Zotero couldn't find the PDF's metadata on import (scanned PDFs, slides, some preprints) or automatic metadata retrieval is off. In Zotero, right-click the PDF and choose **Retrieve Metadata for PDF** or **Create Parent Item…**, and its highlights become citable.

## Display

- **Embedded notes and hover previews show link text.** Citations in `![[Other note]]` embeds and page previews show their link text, not numbers.
