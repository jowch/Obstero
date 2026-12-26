import { Menu, Notice } from "obsidian";
import { type ItemRef, itemId } from "./citations.ts";
import { CopyRefusedError, copyTypes } from "./clipboard.ts";

/**
 * Copies a Zotero item key. Zotero's citation dialog (Add/Edit Citation in Google Docs or Word)
 * matches an exact item key, so pasting it finds the item without Better BibTeX citation keys.
 */
export async function copyItemKey(ref: ItemRef): Promise<void> {
  try {
    await navigator.clipboard.writeText(ref.key);
    new Notice(`Copied ${ref.key}. Paste it into Zotero → Add/Edit Citation.`);
  } catch {
    new Notice(`Could not copy to the clipboard. The Zotero item key is ${ref.key}.`, 10000);
  }
}

/** Copies one formatted reference, with its italics and bold, or as plain text where that's refused. */
export async function copyReference(html: string, text: string): Promise<void> {
  try {
    copyTypes({ "text/plain": text, "text/html": html });
    new Notice("Copied the reference.");
    return;
  } catch (e) {
    console.warn("Zite: couldn't copy the reference's formatting", e);
  }
  try {
    await navigator.clipboard.writeText(text);
    new Notice("Copied the reference as plain text, without italics or bold.");
  } catch (e) {
    new Notice(`Could not copy the reference: ${e instanceof Error ? e.message : String(e)}`, 10000);
  }
}

/**
 * Copies a note, then calls copied. The browser only lets a page write the clipboard right after a
 * keypress or click, and waiting on Zotero can outlast that, so a refused copy offers a button: a
 * click on it is a fresh one.
 */
export function copyNote(data: Record<string, string>, copied: () => void): void {
  const failed = (e: unknown) => new Notice(`Copy failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
  try {
    copyTypes(data);
  } catch (e) {
    if (!(e instanceof CopyRefusedError)) {
      failed(e);
      return;
    }
    const fragment = createFragment((f) => {
      f.createDiv({ text: "Your note is ready to paste." });
      const button = f.createEl("button", { text: "Copy", cls: "mod-cta" });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        try {
          copyTypes(data);
        } catch (err) {
          failed(err);
          return;
        }
        notice.hide();
        copied();
      });
    });
    const notice = new Notice(fragment, 0);
    return;
  }
  copied();
}

/** Adds one "copy key" item per distinct item: a plain title for one item, the link text for several. */
export function addCopyKeyItems(menu: Menu, refs: ItemRef[], texts: string[]): void {
  const seen = new Set<string>();
  const entries: { ref: ItemRef; text: string }[] = [];
  refs.forEach((ref, i) => {
    if (seen.has(itemId(ref))) return;
    seen.add(itemId(ref));
    entries.push({ ref, text: texts[i] ?? ref.key });
  });
  for (const { ref, text } of entries) {
    menu.addItem((item) =>
      item
        .setTitle(entries.length === 1 ? "Copy Zotero item key" : `Copy Zotero item key: ${text}`)
        .setIcon("copy")
        .onClick(() => void copyItemKey(ref)),
    );
  }
}
