import { execFile, execFileSync } from "node:child_process";
import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { SLICE_MIME } from "../../../src/docsclip.ts";
import { FIREFOX_CUSTOM_TYPE, addMacPasteboardTypes } from "../../../src/macclip.ts";
import { fakeZotero } from "../fake-zotero.ts";
import { type Mode, VIEW, addEmbeds, notices, openNote, resetAll, waitForBibliography } from "../helpers.ts";
import { type BROWSERS, copyTypesIn, pasteInto } from "../paste.ts";

/** The items each citation in Copying.md cites, as Zotero's field codes name them. */
const CITED = [
  ["http://zotero.org/users/0/items/WATSON53"],
  ["http://zotero.org/users/0/items/SHANNON4", "http://zotero.org/users/0/items/JUMPER21"],
  ["http://zotero.org/groups/4711/items/VASWANI7"],
];

const PLAIN = `Résumé ● 日本語
DNA is a double helix (Watson, Nature, 1953).
Information — a measure (Shannon, 1948; Jumper, Nature, 2021)
Attention (Vaswani, NeurIPS, 2017)
`;

/** The items a Zotero field code cites. */
function citedBy(code: string): string[] {
  const json = JSON.parse(code.replace(/^ITEM CSL_CITATION /, "")) as { citationItems: { uris: string[] }[] };
  return json.citationItems.map((item) => item.uris[0]);
}

/** Citations in Google Docs' slice, read as the Zotero Connector does: from the named ranges on each link. */
function sliceCitations(slice: string): string[][] {
  const { resolved } = JSON.parse((JSON.parse(slice) as { data: string }).data);
  const ranges = resolved.dsl_styleslices.find((s: any) => s.stsl_type === "named_range").stsl_styles;
  const codes = ranges
    .map((r: any) => (r?.nrs_ei.cv.opValue ?? []).map((id: string) => resolved.dsl_entitymap[id].nre_n as string))
    .filter((names: string[]) => names.length)
    // Each name is Z_F, a six-character key, a three-digit part number, then a piece of the code.
    .map((names: string[]) => names.sort().map((n) => n.slice(12)).join(""));
  return codes.map(citedBy);
}

/** Citations in the HTML that Word reads: fields inside conditional comments. */
function wordCitations(html: string): string[][] {
  const fields = html.matchAll(/<!--\[if supportFields\]>.*?field-begin'><\/span> ADDIN ZOTERO_(.*?) <span/gs);
  return [...fields].map(([, code]) => {
    const text = new Map([["&quot;", '"'], ["&lt;", "<"], ["&gt;", ">"], ["&#45;", "-"], ["&amp;", "&"]]);
    return citedBy(code.replace(/&(quot|lt|gt|#45|amp);/g, (entity) => text.get(entity)!));
  });
}

async function waitForCopied(): Promise<void> {
  await browser
    .waitUntil(async () => (await notices()).includes("Copied."), { timeout: 25000 })
    .catch(async () => {
      throw new Error(`Zite never said it copied. Notices showing: ${JSON.stringify(await notices())}`);
    });
  // Shown when the extra clipboard entries for Safari and Firefox couldn't be added on macOS.
  if ((await notices()).includes("Safari")) {
    throw new Error(`Zite couldn't add the macOS clipboard entries: ${await browser.execute(() => (window as any).warnings.join("\n"))}`);
  }
}

/** Puts something else on the clipboard, so a copy that does nothing can't pass on the last test's. */
async function resetClipboard(): Promise<void> {
  // Through Electron, because the web clipboard needs focus, which the last test's browser may still have.
  // Through its main process: since Electron 45 (Obsidian 1.16's installer) windows have no clipboard module.
  await browser.execute(async () => {
    const { clipboard } = (window as any).require("@electron/remote");
    await clipboard.writeText("not copied yet");
    const text = await clipboard.readText();
    if (text !== "not copied yet") throw new Error(`the clipboard wasn't reset: it holds "${text}"`);
  });
}

/** The system clipboard's text, read through Electron as above. */
function readClipboard(): Promise<string> {
  return browser.execute(async () => (await (window as any).require("@electron/remote").clipboard.readText()) as string);
}

describe("Copy with citations", function () {
  beforeEach(async function () {
    await resetAll();
    await browser.execute(() => document.querySelectorAll(".notice").forEach((el) => el.remove()));
    // Zite logs why the macOS clipboard step failed; keep it to say so if a test fails on that.
    await browser.execute(() => {
      const w = window as any;
      if (!w.warnings) {
        const warn = console.warn;
        console.warn = (...args: unknown[]) => {
          w.warnings.push(args.map(String).join(" "));
          warn(...args);
        };
      }
      w.warnings = [];
    });
    await resetClipboard();
    await obsidianPage.openFile("Copying.md");
  });

  async function copy(): Promise<void> {
    // The browser allows a copy only soon after a click or keypress, as when a user runs the command.
    await $(".workspace-leaf.mod-active .cm-content").click();
    await browser.executeObsidianCommand("zite:copy-google-docs");
    await waitForCopied();
  }

  /** What a page in each browser should get: the text, Word's fields and Docs' slice, or no slice. */
  async function expectPaste(name: keyof typeof BROWSERS, { slice }: { slice: boolean }): Promise<void> {
    const pasted = await pasteInto(name);
    expect(pasted["text/plain"].replace(/\r\n/g, "\n")).toBe(PLAIN);
    expect(pasted["text/html"]).toContain("Résumé ● 日本語");
    expect(wordCitations(pasted["text/html"])).toEqual(CITED);
    if (slice) expect(sliceCitations(pasted[SLICE_MIME])).toEqual(CITED);
    else expect(pasted[SLICE_MIME]).toBeUndefined();
  }

  it("reaches Chromium with live citations for Google Docs and Word", async function () {
    await copy();
    await expectPaste("chromium", { slice: true });
  });

  it("reaches Firefox with Word's citations, and on macOS with Google Docs' too", async function () {
    await copy();
    // Firefox doesn't read custom types that Chromium (Obsidian) wrote. Zite adds Firefox's own entry,
    // on macOS only, so elsewhere Docs' slice stays behind: see docs/known-limitations.md.
    await expectPaste("firefox", { slice: process.platform === "darwin" });
  });

  it("reaches Safari's engine with live citations for Google Docs", async function () {
    // Safari is only on macOS, and so is the clipboard entry Zite adds for it.
    if (process.platform !== "darwin") this.skip();
    await copy();
    await expectPaste("webkit", { slice: true });
  });

  it("still copies when Zotero answers too late for the browser to allow it, after a click on Copy", async function () {
    // The copy waits for two answers in a row, longer than the five seconds Chromium allows after a click.
    // Slowed before the cache is cleared, since clearing makes the open note ask for its citations again.
    fakeZotero().delayMs = 3000;
    await browser.executeObsidian(({ app }) => (app as any).plugins.plugins.zite.cache.clear());
    await $(".workspace-leaf.mod-active .cm-content").click();
    await browser.executeObsidianCommand("zite:copy-google-docs");
    // Chromium 120, in the oldest installer, allows the late copy; newer ones refuse it.
    const chromium = await browser.execute(() => Number(/Chrome\/(\d+)/.exec(navigator.userAgent)![1]));
    if (chromium > 120) {
      const button = $(".notice button.mod-cta");
      await button.waitForDisplayed({ timeout: 20000 });
      expect(await notices()).not.toContain("Copied.");
      // The notice slides in from outside the window; a click aimed while it moves can miss.
      await button.waitForStable();
      await button.click();
    }
    await waitForCopied();
    await expectPaste("chromium", { slice: true });
  });

  it("copies the transfer format for a new Google Doc", async function () {
    await $(".workspace-leaf.mod-active .cm-content").click();
    await browser.executeObsidianCommand("zite:copy-google-docs-new-doc");
    await waitForCopied();
    const pasted = await pasteInto("chromium");
    expect(pasted["text/html"]).toContain("<p>ZOTERO_TRANSFER_DOCUMENT</p>");
    expect(pasted["text/html"].match(/>ITEM CSL_CITATION /g)).toHaveLength(CITED.length);
  });

  it("isn't replaced by the copy of something else selected in Obsidian", async function () {
    // Like a tag in a note's properties, whose own listener copies the tag.
    await browser.execute(() => {
      const pill = document.body.createDiv({ cls: "test-pill", text: "tag", attr: { tabindex: "0", style: "user-select: text" } });
      pill.addEventListener("copy", (e) => {
        e.clipboardData!.setData("text/plain", "just the tag");
        e.preventDefault();
      });
    });
    try {
      await $(".workspace-leaf.mod-active .cm-content").click();
      await browser.execute(() => {
        const pill = document.querySelector<HTMLElement>(".test-pill")!;
        pill.focus();
        // Chromium sends the copy event to where the selection is, not to the focus.
        window.getSelection()!.selectAllChildren(pill);
      });
      await browser.executeObsidianCommand("zite:copy-google-docs");
      await waitForCopied();
      await expectPaste("chromium", { slice: true });
    } finally {
      await browser.execute(() => document.querySelector(".test-pill")!.remove());
    }
  });

  it("keeps a code block in a list to one item in Word", async function () {
    await obsidianPage.openFile("Code in lists.md");
    await copy();
    const pasted = await pasteInto("chromium");
    // Word numbers what follows each newline in a list's code, even the last.
    expect(pasted["text/html"]).toContain("<pre><code>if a:<br><br>  b<br></code></pre>");
    // Code that ends in a blank line keeps it.
    expect(pasted["text/html"]).toContain("<pre><code>last<br><br></code></pre>");
    expect(pasted["text/html"]).toContain("<pre><code>top one\ntop two\n</code></pre>");
    expect(wordCitations(pasted["text/html"])).toEqual([["http://zotero.org/users/0/items/SHANNON4"]]);
    expect(pasted["text/plain"].replace(/\r\n/g, "\n")).toContain("First\nif a:\n\n  b\nThird");
  });

  it("says which images and embeds stay behind", async function () {
    await addEmbeds();
    const readHtml = async () => (await pasteInto("chromium"))["text/html"];
    await copy();
    expect(await notices()).toContain("Not included: 2 PDFs, 1 audio file, 1 video, 1 web page, 3 images. Add what you need after pasting.");
    expect(await notices()).toContain("Images from the web paste into Word, but not into Google Docs (1 in this note).");
    const html = await readHtml();
    // Only the image that other apps can open goes along, and none of the PDF viewer's toolbar.
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toContain('src="data:image/png');
    expect(html).not.toContain("of 0");

    await browser.execute(() => document.querySelectorAll(".notice").forEach((el) => el.remove()));
    // A fresh click: pasting above can outlast the last one.
    await $(".workspace-leaf.mod-active .cm-content").click();
    await browser.executeObsidianCommand("zite:copy-google-docs-new-doc");
    await waitForCopied();
    expect(await notices()).toContain("1 web page, 3 images. Add what you need after pasting.");
    const transfer = await readHtml();
    expect(transfer.match(/<img/g)).toHaveLength(1);
    // Google Docs pastes a title as a first line, which hides the marker from Zotero.
    expect(transfer).not.toContain("<title");
  });

  describe("the macOS step for Safari and Firefox", function () {
    before(function () {
      if (process.platform !== "darwin") this.skip();
    });

    const jxa = (script: string) => execFileSync("osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); ${script}`], { encoding: "utf8" }).trim();
    const addEntry = (text: string) => addMacPasteboardTypes(execFile, [[FIREFOX_CUSTOM_TYPE, new Uint8Array([1, 2, 3])]], text);

    it("waits for a copy that lands after it starts", async function () {
      execFileSync("pbcopy", { input: "from another app" });
      const added = addEntry("our copy").then(() => "ok", String);
      // Obsidian hands a copy to macOS on its own time, and the text before Chromium's custom data.
      await browser.pause(300);
      jxa(`const board = $.NSPasteboard.generalPasteboard;
        board.clearContents;
        board.setStringForType("our copy", "public.utf8-plain-text");
        delay(0.2);
        board.setStringForType("data", "org.chromium.web-custom-data");`);
      expect(await added).toBe("ok");
      expect(jxa(`ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.types).join()`)).toContain(FIREFOX_CUSTOM_TYPE);
      expect(execFileSync("pbpaste", { encoding: "utf8" })).toBe("our copy");
    });

    it("leaves alone something else copied since", async function () {
      execFileSync("pbcopy", { input: "from another app" });
      expect(await addEntry("our copy").then(() => "ok", String)).toContain("changed");
      expect(execFileSync("pbpaste", { encoding: "utf8" })).toBe("from another app");
    });
  });
});

describe("Copy buttons on bibliography entries", function () {
  beforeEach(async function () {
    await resetAll();
    await resetClipboard();
  });

  async function clickCopy(mode: Mode, label: string): Promise<void> {
    const button = $(`${VIEW[mode]} .zite-bibliography-entry:first-child`).$(`button=${label}`);
    await button.scrollIntoView({ block: "center" });
    await button.waitForStable();
    await button.click();
  }

  async function waitForClipboard(text: string): Promise<void> {
    await browser.waitUntil(async () => (await readClipboard()) === text, {
      timeoutMsg: `the clipboard never held "${text}"`,
    });
  }

  for (const mode of ["live", "reading"] as Mode[]) {
    it(`copies the formatted reference and the item key in ${mode === "live" ? "live preview" : "reading view"}`, async function () {
      await openNote("Citations.md", mode);
      await clickCopy(mode, "Reference");
      // No number, and none of the entry's buttons.
      await waitForClipboard("Watson, J. D. & Crick, F. H. C. Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid. Nature 171, 737–738 (1953).");
      const html = (await pasteInto("chromium"))["text/html"];
      expect(html).toContain("<i>Nature</i> <b>171</b>");
      expect(html).not.toContain("<button");
      await clickCopy(mode, "Item key");
      await waitForClipboard("WATSON53");
    });
  }

  it("keeps the formatting where the clipboard API takes only images, as in Obsidian on iOS", async function () {
    await openNote("Citations.md", "reading");
    await browser.execute(() => {
      const { clipboard } = navigator;
      clipboard.write = () => Promise.reject(new Error("Unable to encode image"));
    });
    try {
      await clickCopy("reading", "Reference");
      await browser.waitUntil(async () => (await readClipboard()).startsWith("Watson, J. D."));
      expect((await pasteInto("chromium"))["text/html"]).toContain("<i>Nature</i> <b>171</b>");
    } finally {
      await browser.execute(() => delete (navigator.clipboard as Partial<Clipboard>).write);
    }
  });

  it("falls back to plain text, and says so, when the copy event is refused", async function () {
    await openNote("Citations.md", "reading");
    await browser.execute(() => {
      document.execCommand = () => false;
    });
    try {
      await clickCopy("reading", "Reference");
      await browser.waitUntil(async () => (await readClipboard()).startsWith("Watson, J. D."));
      await browser.waitUntil(async () => (await notices()).includes("Copied the reference as plain text"));
    } finally {
      await browser.execute(() => delete (document as Partial<Document>).execCommand);
    }
  });

  it("copies from a click in Safari's engine, which Obsidian uses on iOS, with nothing selected", async function () {
    // Playwright's WebKit is installed for macOS only. It's the desktop build, not iOS itself.
    if (process.platform !== "darwin") this.skip();
    expect(await copyTypesIn("webkit", { "text/plain": "Nature 171", "text/html": "<i>Nature</i> <b>171</b>" })).toMatchObject({
      "text/plain": "Nature 171",
      // WebKit adds inline styles to the tags when another page reads them.
      "text/html": expect.stringMatching(/<i\b[^>]*>Nature<\/i>.*<b\b[^>]*>171<\/b>/s),
    });
  });

  it("copies from a pop-out window", async function () {
    await openNote("Citations.md", "reading");
    const main = await browser.getWindowHandle();
    await browser.executeObsidian(({ app }) => void app.workspace.moveLeafToPopout(app.workspace.getMostRecentLeaf()!));
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length > 1);
    const popout = (await browser.getWindowHandles()).find((h) => h !== main)!;
    try {
      for (const [label, text] of [["Reference", /^Watson, J\. D\..*\(1953\)\.$/], ["Item key", /^WATSON53$/]] as const) {
        await browser.switchToWindow(popout);
        const button = $(`${VIEW.reading} .zite-bibliography-entry:first-child`).$(`button=${label}`);
        await button.waitForExist();
        await button.click();
        await browser.switchToWindow(main);
        await browser.waitUntil(async () => text.test(await readClipboard()), {
          timeoutMsg: `${label} copied nothing from the pop-out window`,
        });
      }
    } finally {
      await browser.switchToWindow(main);
      await browser.executeObsidian(({ app }) => app.workspace.detachLeavesOfType("markdown"));
    }
  });

  it("offers no reference until Zotero has formatted the entry", async function () {
    fakeZotero().bibStatus = 500;
    await openNote("Citations.md", "reading", { waitForEntries: false });
    const entry = $(`${VIEW.reading} .zite-bibliography-entry:first-child`);
    await entry.waitForExist();
    expect(await entry.$("button=Item key").isExisting()).toBe(true);
    expect(await entry.$("button=Reference").isExisting()).toBe(false);
    fakeZotero().bibStatus = 0;
    await browser.executeObsidianCommand("zite:refresh-citations");
    await waitForBibliography("reading");
    expect(await $(`${VIEW.reading} .zite-bibliography-entry:first-child`).$("button=Reference").isExisting()).toBe(true);
  });
});
