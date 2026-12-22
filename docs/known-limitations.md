# Known limitations

The details behind the short list in the [README](../README.md#limitations).

## Zotero and platforms

- **Without the Zotero app or a key, references don't load.** Zite doesn't store formatted references in your notes. With Zotero closed and no Zotero API key, citations still show their numbers, but hover cards and the bibliography fall back to each citation's link text. "Zotero offline" appears in the status bar, and everything fills in on its own once Zotero is back.
- **Reading from zotero.org.** With an API key, Zite reads your synced library from Zotero's web API while the app is closed. It sees only what Zotero has synced, so a new item or highlight shows up after the next sync. Citation styles installed only in the Zotero app aren't available there; use a style from zotero.org/styles. Image highlights still come from the app's cache folder. Zite keeps one search copy, kept current by whichever answers: the app while it's open, zotero.org while it's closed. The first time the app closes, zotero.org fills in only what the copy lacks, which takes about a second; if the app hasn't synced recently, edits made on other devices before then show up only once Zotero runs and syncs. zotero.org never replaces an edit the app made and hasn't uploaded yet. An edit made on another device whose clock runs behind this computer's also waits for Zotero. If the app turns out to be signed in to another Zotero account than the key's, My Library is left to the app, and items added to it elsewhere show up only through the app. Zite learns that the first time the app runs with the key (and again after a Reload); until then, if the app is signed in to another account, the key's My Library items can briefly show alongside the app's. **Reload citations from Zotero** empties the copy and fills it again from whichever is in use, so search is empty meanwhile: about 10 seconds from the app, a minute or two from zotero.org for a big library.
- **Phones and tablets read from zotero.org.** Zotero's local API runs on your computer and isn't reachable from Obsidian on a phone or tablet, so there Zite always reads your synced library from zotero.org and needs **Sign in with Zotero** or an API key. Image highlights come from the Zotero app's cache folder, so they don't show on mobile. Clicking a citation opens it in the Zotero app for iPhone when that's installed (group-library links haven't been tried there). Mobile has been tried on iPhone only, not Android, and Copy with citations hasn't been tried there.
- **Pasting tried by hand on macOS only.** Copy with citations has been tried with Google Docs in Chrome, Safari and Firefox, and with Word, all on macOS. On Windows and Linux, automated tests check that the copy reaches Chromium complete, so Google Docs in Chrome, and Word on Windows, should work, but haven't been tried.
- **On Windows and Linux, citations won't link in Google Docs in Firefox.** Firefox gets the text and formatting, but can't read the part of the copy that carries citations for Google Docs. On a Mac, Zite adds that part in the form Firefox reads; Obsidian has no way to do that on Windows or Linux without losing the rest of the copy. Paste in Chrome there.
- **Zotero versions.** Zotero 7 is the minimum, since it introduced the local API. Only Zotero 10 has been tested.

## Copying into Google Docs and Word

- **Google Docs' clipboard format is undocumented.** Copy with citations writes the same internal format Google Docs uses for its own copy and paste, which is what lets the Zotero Connector relink citations as you paste. Google could change that format at any time. If pasting stops working, use **Copy for a new Google Doc (Zotero transfer format)** or **Export to Google Docs**.
- **Copy again before pasting a second time.** If you paste the same copy twice into one Google Doc, Zotero may ask at the next Refresh whether to keep your modifications, once per citation. Answer No, or avoid it by running Copy with citations again before each paste.
- **No bibliography in the copy.** Add one in the document with Zotero → Add/Edit Bibliography.

## Highlights

- **A PDF that isn't downloaded won't open.** Clicking a highlight citation does nothing if the PDF hasn't been downloaded to this computer yet, because Zotero's `zotero://open-pdf` link doesn't fetch synced files. Open the PDF once in Zotero (right-click the citation → **Show item in Zotero**) and the link works from then on.
- **Image annotations need Zotero to draw them first.** Zotero's local API doesn't serve annotation pictures, so Zite reads the copy Zotero saves in its cache folder. Zotero writes that copy when it draws the annotation on this computer, for example when you create it or open its PDF. Until then the hover says "Image will load after opening the PDF in Zotero."
- **Highlights in a standalone PDF don't show in the picker.** A PDF with no parent item in Zotero has nothing for the bibliography to list, so its highlights are left out. This happens when Zotero couldn't find the PDF's metadata on import (scanned PDFs, slides, some preprints) or automatic metadata retrieval is off. In Zotero, right-click the PDF and choose **Retrieve Metadata for PDF** or **Create Parent Item…**, and its highlights become citable.

## Display

- **Embedded notes and hover previews show link text.** Citations in `![[Other note]]` embeds and page previews show their link text, not numbers.
