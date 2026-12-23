import { spawn } from "node:child_process";
import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { SLICE_MIME } from "../../../src/docsclip.ts";
import { fakeZotero } from "../fake-zotero.ts";
import { resetAll } from "../helpers.ts";
import { type BROWSERS, pasteInto } from "../paste.ts";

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

const notices = () => browser.execute(() => [...document.querySelectorAll(".notice")].map((el) => el.textContent ?? "").join("\n"));

async function waitForCopied(): Promise<void> {
  await browser
    .waitUntil(async () => (await notices()).includes("Copied."), { timeout: 25000 })
    .catch(async () => {
      throw new Error(`Zite never said it copied. Notices showing: ${JSON.stringify(await notices())}`);
    });
  console.log(await browser.execute(() => (window as any).warnings.join("\n")));
  // Shown when the extra clipboard entries for Safari and Firefox couldn't be added on macOS.
  if ((await notices()).includes("Safari")) {
    throw new Error(`Zite couldn't add the macOS clipboard entries: ${await browser.execute(() => (window as any).warnings.join("\n"))}`);
  }
}

// Temporary: logs each state of the macOS clipboard, with times, from before a copy.
const WATCH = `
ObjC.import("AppKit");
function run() {
  const board = $.NSPasteboard.generalPasteboard;
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  const say = (s) => out.writeData($.NSString.alloc.initWithUTF8String(s + "\\n").dataUsingEncoding($.NSUTF8StringEncoding));
  let last = "";
  const end = Date.now() + 8000;
  say("ready " + Date.now());
  while (Date.now() < end) {
    const before = Date.now();
    const types = ObjC.deepUnwrap(board.types) || [];
    const text = board.stringForType("public.utf8-plain-text");
    const state = board.changeCount + " types " + types.length + " custom " + types.includes("org.chromium.web-custom-data") + " safari " + types.includes("com.apple.WebKit.custom-pasteboard-data") + " text " + (text.isNil() ? "nil" : text.js.length);
    if (state !== last) say("state " + before + "-" + Date.now() + " " + state);
    last = state;
    delay(0.002);
  }
}`;

async function watched(copy: () => Promise<void>): Promise<void> {
  const child = spawn("osascript", ["-l", "JavaScript", "-e", WATCH]);
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  await new Promise<void>((resolve) => {
    child.stdout.on("data", (d) => {
      log += d;
      if (log.includes("ready")) resolve();
    });
    child.on("exit", () => resolve());
  });
  await browser.execute(() => {
    document.addEventListener("copy", () => ((window as any).copiedAt = Date.now()), { capture: true, once: true });
  });
  try {
    await copy();
  } finally {
    const at = await browser.execute(() => (window as any).copiedAt as number);
    const clip = await browser.execute(() => (window as any).warnings.join("\n") as string);
    await browser.pause(300);
    child.kill();
    console.log("WATCH " + JSON.stringify({ at, log: log.trim().split("\n"), clip }));
  }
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
    // Something else on the clipboard, so a copy that does nothing can't pass on the last test's.
    // Through Electron, because the web clipboard needs focus, which the last test's browser may still have.
    // Through its main process: since Electron 45 (Obsidian 1.16's installer) windows have no clipboard module.
    await browser.execute(async () => {
      const { clipboard } = (window as any).require("@electron/remote");
      await clipboard.writeText("not copied yet");
      const text = await clipboard.readText();
      if (text !== "not copied yet") throw new Error(`the clipboard wasn't reset: it holds "${text}"`);
    });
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
    await watched(copy);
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

  it("adds Safari's citations on macOS even when Obsidian is slow to hand over the copy", async function () {
    if (process.platform !== "darwin") this.skip();
    await browser.execute(() => {
      // What was copied before came from another app, as it usually does.
      (window as any).require("child_process").execFileSync("pbcopy", { input: "from another app" });
      // A copy reaches the clipboard through Obsidian's main process, so keep that busy, long enough
      // for Zite's macOS step to start before the copy arrives.
      const remote = (window as any).require("@electron/remote");
      const { spawnSync } = remote.require("child_process");
      const freeze = () => {
        remote.getGlobal("setTimeout")(spawnSync, 0, "sleep", ["2"]);
        // Hold the copy until the freeze has begun.
        const start = Date.now();
        while (Date.now() - start < 50);
        console.warn("CLIPTIME freeze test copy event " + Date.now());
      };
      document.addEventListener("copy", freeze, { capture: true, once: true });
    });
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
});
