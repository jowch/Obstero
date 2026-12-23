import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { fakeZotero } from "../fake-zotero.ts";
import { type Mode, VIEW, bibliographies, citations, openNote, resetAll, setMode, waitForBibliography, withPlugin } from "../helpers.ts";

/** Lets the startup's own time limit on the saved copy pass first, so it can't end a test's wait early. */
async function startupWaitOver(): Promise<void> {
  await browser.waitUntil(async () => browser.executeObsidian(({ app }) => (app as any).plugins.plugins.zite.savedWaitOver === true), {
    timeout: 20_000,
    timeoutMsg: "the startup wait on the saved copy never ended",
  });
}

async function statusBar(): Promise<string | null> {
  return browser.execute(() => {
    const el = document.querySelector<HTMLElement>(".zite-status");
    return el && el.style.display !== "none" && el.isConnected && el.offsetParent !== null ? el.textContent : null;
  });
}

const NOTICE = "Zotero isn't answering, so these are short references saved on this device, not in your citation style.";
const REFUSED_NOTICE = "Short references saved on this device, until Zotero can format them in your citation style.";

async function citationLabels(mode: Mode): Promise<(string | null)[]> {
  return browser.execute((sel) => [...document.querySelectorAll(`${sel} .zite-cite`)].map((el) => el.getAttribute("aria-label")), VIEW[mode]);
}

async function savedNote(mode: Mode): Promise<string | null> {
  return browser.execute((sel) => document.querySelector(`${sel} .zite-bibliography-saved`)?.textContent ?? null, VIEW[mode]);
}

async function bibliographyError(): Promise<string | null> {
  return browser.execute(() => document.querySelector(".zite-bibliography-error")?.textContent ?? null);
}

describe("Zotero closed", function () {
  beforeEach(resetAll);

  it("keeps numbers, shows short references from the saved copy, and recovers when Zotero is back", async function () {
    fakeZotero().online = false;
    await openNote("Citations.md", "live", { waitForEntries: false });
    await browser.waitUntil(async () => (await statusBar()) === "Zotero offline", {
      timeoutMsg: "the status bar never said Zotero is offline",
    });
    expect(await citations("live")).toEqual(["[1]", "[2, 3]", "[1]", "[4]", "[3]"]);
    // Each entry is a short reference built from the search cache, with a note saying so.
    const watson = "Watson, Crick. Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid. Nature (1953).";
    await browser.waitUntil(async () => (await bibliographies("live"))[0]?.entries[0]?.text === watson, {
      timeoutMsg: "the first entry never showed the saved short reference",
    });
    expect(await savedNote("live")).toBe(NOTICE);
    // That one quiet line stands in for the red error: there's nothing to fix, only to wait for.
    expect(await bibliographyError()).toBeNull();
    // Nothing formatted means no Article link yet.
    expect((await bibliographies("live"))[0].entries[0].links).toEqual(["Zotero"]);
    // The citation's tooltip, away from the notice, says the reference is a saved one.
    expect((await citationLabels("live"))[0]).toBe(`[1] ${watson} (saved on this device)`);
    // Reading view shows the same.
    await setMode("reading");
    await browser.waitUntil(async () => (await bibliographies("reading"))[0]?.entries[0]?.text === watson, {
      timeoutMsg: "reading view never showed the saved short reference",
    });
    expect(await savedNote("reading")).toBe(NOTICE);
    expect((await citationLabels("reading"))[0]).toBe(`[1] ${watson} (saved on this device)`);
    await setMode("live");

    fakeZotero().online = true;
    // Clicking the status bar item pings Zotero and retries what failed, without a reload.
    // Clicked from inside the page: Zite's own ping may have found Zotero first and hidden the item.
    await browser.execute(() => document.querySelector<HTMLElement>(".zite-status")!.click());
    await waitForBibliography("live");
    const [first] = (await bibliographies("live"))[0].entries;
    expect(first.text).toContain("Molecular Structure of Nucleic Acids");
    expect(first.text).not.toBe(watson);
    expect(first.links).toContain("Article");
    expect(await savedNote("live")).toBeNull();
    await browser.waitUntil(async () => (await statusBar()) === null, { timeoutMsg: "the offline notice stayed" });
  });

  it("falls back to link text without a saved copy, and redraws once the saved copy loads", async function () {
    await browser.executeObsidian(({ app }) => {
      const plugin = (app as any).plugins.plugins.zite;
      plugin.savedTextForTest = plugin.cache.savedText;
      plugin.cache.savedText = () => undefined;
    });
    try {
      fakeZotero().online = false;
      await openNote("Citations.md", "live", { waitForEntries: false });
      await browser.waitUntil(async () => ((await bibliographies("live"))[0]?.entries[0]?.text ?? "") === "Watson, Nature, 1953 (could not load from Zotero)", {
        timeoutMsg: "the first entry never fell back to its link text",
      });
      expect(await savedNote("live")).toBeNull();
      // The saved copy finishes loading after the note drew: the note redraws with it.
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.cache.savedText = plugin.savedTextForTest;
        plugin.library.changed();
      });
      await browser.waitUntil(async () => ((await bibliographies("live"))[0]?.entries[0]?.text ?? "").startsWith("Watson, Crick."), {
        timeoutMsg: "the note never redrew with the saved copy",
      });
      expect(await savedNote("live")).toBe(NOTICE);
    } finally {
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.cache.savedText = plugin.savedTextForTest;
      });
    }
  });

  it("shows no error while the saved copy is still being read at startup, then the quiet line", async function () {
    fakeZotero().online = false;
    await startupWaitOver();
    // As just after Obsidian starts: the saved copy isn't read yet when the first fetch fails.
    await browser.executeObsidian(({ app }) => {
      const plugin = (app as any).plugins.plugins.zite;
      plugin.savedTextForTest = plugin.cache.savedText;
      plugin.cache.savedText = () => undefined;
      plugin.library.opened = false;
      plugin.savedWaitOver = false;
      // Fetched again from here, while Zotero is away.
      plugin.cache.clear();
    });
    try {
      await openNote("Citations.md", "live", { waitForEntries: false });
      await browser.waitUntil(async () => ((await bibliographies("live"))[0]?.entries[0]?.text ?? "") === "Watson, Nature, 1953 (loading…)", {
        timeoutMsg: "the entry didn't wait as loading for the saved copy",
      });
      expect(await bibliographyError()).toBeNull();
      expect(await savedNote("live")).toBeNull();
      // One library of the saved copy is in, others not yet: what's saved already shows, as saved.
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.cache.savedText = plugin.savedTextForTest;
        plugin.cache.refreshFailed();
      });
      await browser.waitUntil(async () => (await savedNote("live")) === NOTICE, { timeoutMsg: "saved references showed without the quiet line" });
      expect(await bibliographyError()).toBeNull();
      // The saved copy has been read: the note redraws with it, still without red.
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.library.opened = true;
        plugin.library.changed();
      });
      await browser.waitUntil(async () => (await savedNote("live")) === NOTICE, { timeoutMsg: "the quiet line never came" });
      expect(await bibliographyError()).toBeNull();
    } finally {
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.cache.savedText = plugin.savedTextForTest;
        plugin.library.opened = true;
        plugin.savedWaitOver = true;
      });
    }
  });

  it("stops waiting on a saved copy that never comes, and shows the error", async function () {
    await startupWaitOver();
    fakeZotero().online = false;
    await browser.executeObsidian(({ app }) => {
      const plugin = (app as any).plugins.plugins.zite;
      plugin.savedTextForTest = plugin.cache.savedText;
      plugin.cache.savedText = () => undefined;
      plugin.library.opened = false;
      plugin.savedWaitOver = false;
      // Fetched again from here, while Zotero is away.
      plugin.cache.clear();
    });
    try {
      await openNote("Citations.md", "live", { waitForEntries: false });
      await browser.waitUntil(async () => ((await bibliographies("live"))[0]?.entries[0]?.text ?? "").endsWith("(loading…)"));
      // The read stalls past its time limit: the note says what's wrong after all.
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.savedWaitOver = true;
        plugin.cache.refreshFailed();
      });
      await browser.waitUntil(async () => (await bibliographyError()) !== null, { timeoutMsg: "the error never showed" });
    } finally {
      await browser.executeObsidian(({ app }) => {
        const plugin = (app as any).plugins.plugins.zite;
        plugin.cache.savedText = plugin.savedTextForTest;
        plugin.library.opened = true;
        plugin.savedWaitOver = true;
      });
    }
  });

  it("stops saying Zotero can't be reached as soon as it answers, while entries still load", async function () {
    fakeZotero().online = false;
    await openNote("Citations.md", "live", { waitForEntries: false });
    await browser.waitUntil(async () => (await statusBar()) === "Zotero offline");
    await browser.waitUntil(async () => (await savedNote("live")) === NOTICE, { timeoutMsg: "no offline notice" });
    // Zotero is back, but slow to format, as just after it starts.
    fakeZotero().bibDelayMs = 3000;
    fakeZotero().online = true;
    await browser.execute(() => document.querySelector<HTMLElement>(".zite-status")!.click());
    await browser.waitUntil(async () => (await statusBar()) === null, { timeout: 2000, timeoutMsg: "the status bar stayed offline" });
    await browser.waitUntil(async () => (await savedNote("live")) === null && (await bibliographyError()) === null, {
      timeout: 1500,
      timeoutMsg: "the bibliography kept saying Zotero can't be reached after the status bar cleared",
    });
    expect((await bibliographies("live"))[0].entries[0].text).toContain("(loading…)");
    await waitForBibliography("live");
  });

  it("keeps the saved short references through a style change while offline", async function () {
    fakeZotero().online = false;
    await openNote("Citations.md", "reading", { waitForEntries: false });
    const startsWithWatson = async () => ((await bibliographies("reading"))[0]?.entries[0]?.text ?? "").startsWith("Watson, Crick.");
    await browser.waitUntil(startsWithWatson, { timeoutMsg: "no saved short reference before the style change" });
    await withPlugin("setStyle", "apa");
    // The style change forgets every entry and asks again; offline, the saved references come back.
    // One read per check: a redraw in reading view takes the bibliography away for a moment.
    const settled = async () => {
      const text = (await bibliographies("reading"))[0]?.entries[0]?.text ?? "";
      return text.startsWith("Watson, Crick.") && !text.includes("(loading…)") && (await savedNote("reading")) === NOTICE;
    };
    await browser.waitUntil(settled, { timeoutMsg: "the saved short references didn't come back after the style change" });
  });

  it("keeps a refusal red beside the saved short references, since it needs fixing", async function () {
    fakeZotero().bibStatus = 400;
    await openNote("Citations.md", "live", { waitForEntries: false });
    await browser.waitUntil(async () => (await savedNote("live")) === REFUSED_NOTICE, {
      timeoutMsg: "the saved-references notice for a refusal never showed",
    });
    expect(await bibliographyError()).not.toBeNull();
    expect((await bibliographies("live"))[0].entries[0].text).toMatch(/^Watson, Crick\./);
  });

  it("recovers on window focus as well", async function () {
    fakeZotero().online = false;
    await openNote("Citations.md", "reading", { waitForEntries: false });
    await browser.waitUntil(async () => (await statusBar()) === "Zotero offline");
    fakeZotero().online = true;
    await browser.execute(() => window.dispatchEvent(new Event("focus")));
    await waitForBibliography("reading");
    expect(await bibliographies("reading")).toHaveLength(1);
  });

  it("searches the saved copy in the picker while Zotero can't be reached, and says why", async function () {
    fakeZotero().online = false;
    await browser.executeObsidian(({ app }) => (app as any).plugins.plugins.zite.library.reload().catch(() => {}));
    await obsidianPage.openFile("Draft.md");
    await browser.executeObsidianCommand("zite:insert-citation");
    await $(".prompt-input").waitForDisplayed();
    await browser.keys("alphafold");
    await browser.waitUntil(async () => (await $$(".suggestion-item")).length > 0, { timeoutMsg: "the saved copy wasn't searched" });
    await browser.keys(" qwertyuiop");
    await browser.waitUntil(
      async () => ((await browser.execute(() => document.querySelector(".suggestion-empty")?.textContent)) ?? "").includes("Could not reach Zotero"),
      { timeoutMsg: "the picker never said Zotero is unreachable" },
    );
    await browser.keys("Escape");
  });
});
