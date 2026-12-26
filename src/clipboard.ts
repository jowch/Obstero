/** Clipboard helpers kept free of Obsidian imports so they can be tested. */

/** The browser refused a copy because it didn't follow a keypress or click closely enough. */
export class CopyRefusedError extends Error {
  constructor() {
    super("The clipboard refused the copy.");
    this.name = "CopyRefusedError";
  }
}

/**
 * Puts several types on the clipboard at once, custom ones included, through a copy event.
 * Not navigator.clipboard.write: it takes no custom types, and in Obsidian's iOS app HTML fails with
 * "Unable to encode image", the error its native clipboard plugin gives for bad image data.
 */
export function copyTypes(data: Record<string, string>, doc: Document = activeDocument): void {
  let written = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    for (const [type, value] of Object.entries(data)) e.clipboardData.setData(type, value);
    e.preventDefault();
    // Some of Obsidian's own copy listeners, such as a selected tag's, would replace the data.
    e.stopPropagation();
    written = true;
  };
  doc.addEventListener("copy", onCopy, true);
  try {
    // A copy event is the only way to put custom types (Google Docs' slice) on the clipboard
    // synchronously, inside the click or keypress that allows it. execCommand is deprecated but has
    // no replacement for this, so its lint warning stays.
    doc.execCommand("copy");
  } finally {
    doc.removeEventListener("copy", onCopy, true);
  }
  if (!written) throw new CopyRefusedError();
}
