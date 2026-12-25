import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { fakeZotero } from "../fake-zotero.ts";
import { VIEW, bibliographies, openNote, resetAll, waitForBibliography } from "../helpers.ts";

const WATSON = "[Watson, Nature, 1953](zotero://select/library/items/WATSON53)";

const firstEntry = async () => (await bibliographies("live"))[0]?.entries[0]?.text ?? "";

/** Comes back to Obsidian from another window, with the last sync that long ago (by default, long enough to look again). */
async function refocus(sinceSync = 3_600_000): Promise<void> {
  await browser.executeObsidian(({ app }, sinceSync) => {
    (app as any).plugins.plugins.zite.library.syncedAt = Date.now() - sinceSync;
    window.dispatchEvent(new Event("focus"));
  }, sinceSync);
}

describe("Changes in Zotero", function () {
  beforeEach(resetAll);

  it("fills in a paper that reaches Zotero after the note asked for it", async function () {
    const arrive = fakeZotero().holdBack("WATSON53");
    await obsidianPage.write("Late.md", `DNA ${WATSON}.\n\nEnd.`);
    await openNote("Late.md", "live", { waitForEntries: false });
    await browser.waitUntil(async () => (await firstEntry()).endsWith("(not found in Zotero)"), { timeoutMsg: "the paper wasn't reported missing" });
    arrive();
    await refocus();
    await browser.waitUntil(async () => (await firstEntry()).includes("171, 737–738 (1953)"), { timeoutMsg: "the paper never showed" });
  });

  it("shows a title edited in Zotero, asking only for that paper", async function () {
    await openNote("Citations.md", "live");
    fakeZotero().requests = [];
    fakeZotero().editTitle("WATSON53", "A corrected title");
    await refocus();
    await browser.waitUntil(async () => (await firstEntry()).includes("A corrected title"), { timeoutMsg: "the old title stayed" });
    await waitForBibliography("live");
    const formatted = fakeZotero().requests.filter((r) => r.params.include?.includes("bib"));
    expect(formatted.map((r) => r.params.itemKey)).toEqual(["WATSON53"]);
  });

  it("looks for changes less often with Zotero 9, where every sync reads whole lists", async function () {
    const syncs = () => fakeZotero().requests.filter((r) => r.params.format === "versions").length;
    fakeZotero().version = "9.0.0";
    await refocus(10_000);
    await browser.pause(1000);
    expect(syncs()).toBe(0);
    await refocus(61_000);
    await browser.waitUntil(() => syncs() > 0, { timeoutMsg: "Zotero 9 was never asked" });
    fakeZotero().version = "10.0.11";
    await browser.waitUntil(() => browser.executeObsidian(({ app }) => !(app as any).plugins.plugins.zite.library.running));
    fakeZotero().requests = [];
    await refocus(10_000);
    await browser.waitUntil(() => syncs() > 0, { timeoutMsg: "Zotero 10 was never asked" });
  });

  it("copies the rest of a note that cites a group this Zotero doesn't have", async function () {
    await obsidianPage.write("Gone.md", `DNA ${WATSON} and [Kim, Cell, 2020](zotero://select/groups/9999/items/ABCDEFGH).\n\nEnd.`);
    await openNote("Gone.md", "live", { waitForEntries: false });
    // The browser allows a copy only soon after a click.
    await $(`${VIEW.live} .cm-content`).click();
    await browser.executeObsidianCommand("zite:copy-google-docs");
    const notices = () => browser.execute(() => [...document.querySelectorAll(".notice")].map((n) => n.textContent ?? "").join("\n"));
    await browser.waitUntil(async () => (await notices()).includes("Left out (not in Zotero, or in a group library Zite can't read): Kim, Cell, 2020"), {
      timeoutMsg: "the copy never said what it left out",
    });
    expect(await notices()).not.toContain("Copy failed");
  });
});
