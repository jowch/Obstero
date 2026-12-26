import { browser } from "@wdio/globals";
import { fakeZotero } from "../fake-zotero.ts";
import { type Mode, VIEW, bibliographies, citations, openNote, resetAll, setMode, waitForBibliography, waitForHighlight, withPlugin } from "../helpers.ts";

const WATSON = "Watson, J. D. & Crick, F. H. C. Molecular Structure of Nucleic Acids";

describe("Rendering citations", function () {
  beforeEach(resetAll);

  for (const mode of ["live", "reading"] as Mode[]) {
    describe(mode === "live" ? "live preview" : "reading view", function () {
      it("numbers citations in order of first use and groups adjacent links", async function () {
        await openNote("Citations.md", mode);
        // Watson; Shannon+Jumper grouped; Watson again; the group-library paper; a Jumper highlight.
        expect(await citations(mode)).toEqual(["[1]", "[2, 3]", "[1]", "[4]", "[3]"]);
      });

      it("numbers citations after code blocks in lists and quotes, and none in the code", async function () {
        await openNote("Code blocks.md", mode);
        expect(await citations(mode)).toEqual(["[1]", "[2]", "[1]", "[3]"]);
      });

      it("draws one bibliography with each item once, from both libraries", async function () {
        await openNote("Citations.md", mode);
        const bibs = await bibliographies(mode);
        expect(bibs).toHaveLength(1);
        expect(bibs[0].heading).toBe("References");
        expect(bibs[0].entries.map((e) => e.number)).toEqual(["1.", "2.", "3.", "4."]);
        expect(bibs[0].entries[0].text).toContain(WATSON);
        expect(bibs[0].entries[3].text).toContain("Attention is All you Need");
        // An item with a DOI links to the article; one without (Vaswani) only to Zotero.
        expect(bibs[0].entries[0].links).toEqual(["Article", "Zotero"]);
        expect(bibs[0].entries[3].links).toEqual(["Zotero"]);
      });
    });
  }

  it("fills in live preview after a switch from reading view, with one bibliography", async function () {
    // Hold Zotero's answers until reading view shows, so they arrive while live preview is hidden.
    fakeZotero().delayMs = 500;
    await openNote("Citations.md", "reading");
    await setMode("live");
    await waitForBibliography("live");
    await setMode("reading");
    await waitForBibliography("reading");
    expect(await bibliographies("reading")).toHaveLength(1);
    expect(await bibliographies("live")).toHaveLength(1);
  });

  it("numbers citations in callouts in live preview, and keeps them up to date", async function () {
    await openNote("Callouts and tables.md", "live");
    expect(await citations("live")).toEqual(["[1]", "[2, 3]", "[2]"]);
    // Read inside the page, because Zite replaces the element when the numbers change.
    const tooltip = () => browser.execute((sel) => document.querySelector(`${sel} .cm-callout .zite-cite`)?.getAttribute("aria-label"), VIEW.live);
    expect(await tooltip()).toContain("2. Shannon, C. E. A Mathematical Theory of Communication");
    // A new first citation changes the numbers, though the callout stays as it is.
    await browser.executeObsidian(({ app, obsidian }) => {
      const { editor } = app.workspace.getActiveViewOfType(obsidian.MarkdownView)!;
      editor.replaceRange("New [Vaswani, NeurIPS, 2017](zotero://select/groups/4711/items/VASWANI7).\n\n", { line: 0, ch: 0 });
    });
    const renumbered = async () => (await citations("live")).join() === "[1],[2],[3, 4],[3]";
    await browser.waitUntil(renumbered, { timeoutMsg: "the numbers in the callout never changed" });
    expect(await tooltip()).toContain("3. Shannon, C. E.");

    // Turning Zite off leaves the links Obsidian drew, and turning it on again numbers them.
    await withPlugin("unload");
    const links = () => browser.execute(() => [...document.querySelectorAll(".cm-callout a")].map((el) => el.textContent));
    expect(await links()).toEqual(["Shannon, 1948", "Jumper, Nature, 2021"]);
    await withPlugin("load");
    await browser.waitUntil(renumbered, { timeoutMsg: "the callout wasn't numbered again" });
  });

  it("leaves tables and embedded notes inside a callout safe", async function () {
    await openNote("Callouts.md", "live");
    const shannon = "[Shannon, 1948](zotero://select/library/items/SHANNON4)";
    const note = `Start.\n\n> [!note] Table\n> | Paper | Year |\n> | --- | --- |\n> | ${shannon} | 1948 |\n\n> [!note] Embed\n> ![[Citations]]\n>\n> And ${shannon}\n\nEnd.\n`;
    const editor = <T>(fn: string, arg?: string) =>
      browser.executeObsidian(({ app, obsidian }, fn, arg) => (app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor as any)[fn](arg), fn, arg) as Promise<T>;
    await editor("setValue", note);
    const drawn = () =>
      browser.execute((sel) => {
        const callouts = [...document.querySelectorAll(`${sel} .cm-callout`)];
        return {
          numbers: callouts.map((c) => [...c.querySelectorAll(".zite-cite")].map((el) => el.textContent).join()),
          embedded: callouts.flatMap((c) => [...c.querySelectorAll('.markdown-embed a[href^="zotero:"]')]).length,
          editable: callouts.flatMap((c) => [...c.querySelectorAll(".cm-table-widget")]).length,
        };
      }, VIEW.live);
    await browser.waitUntil(async () => (await drawn()).embedded > 0, { timeoutMsg: "the embedded note never showed its links" });
    // Obsidian can't edit this table in place, so nothing in it is written back. If that changes, its links must stay.
    expect(await drawn()).toMatchObject({ numbers: ["[1]", "[1]"], editable: 0 });

    // Editing the row in the callout's source keeps the link.
    await browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.setCursor({ line: 5, ch: 4 }));
    await browser.keys(["x"]);
    await browser.waitUntil(async () => (await editor<string>("getValue")) !== note, { timeoutMsg: "nothing was typed" });
    expect(await editor<string>("getValue")).toBe(note.replace(`> | ${shannon}`, `> | x${shannon}`));
  });

  it("numbers a callout again that was off screen while Zite was reloaded", async function () {
    await openNote("Callouts.md", "live");
    const insert = (text: string, line: number) =>
      browser.executeObsidian(
        ({ app, obsidian }, text, line) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.replaceRange(text, { line, ch: 0 }),
        text,
        line,
      );
    const scrollTo = (top: number) => browser.execute((sel, top) => document.querySelector(`${sel} .cm-scroller`)!.scrollTo(0, top), VIEW.live, top);
    const inCallout = () => browser.execute(() => [...document.querySelectorAll(".cm-callout .zite-cite")].map((el) => el.textContent).join());
    expect(await inCallout()).toBe("[2],[3]");
    await insert("Filler.\n\n".repeat(300), 6);
    await scrollTo(3000);
    await browser.waitUntil(async () => (await inCallout()) === "", { timeoutMsg: "the callout never left the screen" });

    await withPlugin("unload");
    await withPlugin("load");
    await insert("New [Vaswani, NeurIPS, 2017](zotero://select/groups/4711/items/VASWANI7).\n\n", 0);
    await scrollTo(0);
    await browser.waitUntil(async () => (await inCallout()) === "[3],[4]", { timeoutMsg: "the callout kept its old numbers" });
  });

  it("keeps the links in the note when a callout is typed in, ticked and folded", async function () {
    await openNote("Callouts.md", "live");
    const text = () => browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.getValue());
    const before = await text();
    const numbers = ["[1]", "[2]", "[3]", "[2]"];
    expect(await citations("live")).toEqual(numbers);

    // Typing goes into the callout's source, and Obsidian draws the callout again afterwards.
    await browser.executeObsidian(({ app, obsidian }) => {
      const { editor } = app.workspace.getActiveViewOfType(obsidian.MarkdownView)!;
      editor.setCursor({ line: 3, ch: editor.getLine(3).length });
      editor.focus();
    });
    await browser.keys(["x"]);
    const typed = before.replace("SHANNON4)", "SHANNON4)x");
    await browser.waitUntil(async () => (await text()) !== before, { timeoutMsg: "nothing was typed" });
    expect(await text()).toBe(typed);
    await browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.setCursor({ line: 0, ch: 0 }));
    await browser.waitUntil(async () => (await citations("live")).join() === numbers.join(), { timeoutMsg: "the callout wasn't numbered again" });

    // Ticking a box writes to the note from the drawn callout.
    const boxes = await $$(`${VIEW.live} .cm-callout input[type=checkbox]`);
    await boxes[0].click();
    const ticked = typed.replace("- [ ] Read", "- [x] Read");
    await browser.waitUntil(async () => (await text()) !== typed, { timeoutMsg: "the box was never ticked" });
    expect(await text()).toBe(ticked);
    await $(`${VIEW.live} .cm-callout .callout-fold`).click();
    expect(await text()).toBe(ticked);
    const onDisk = () => browser.executeObsidian(({ app }) => app.vault.adapter.read("Callouts.md"));
    await browser.waitUntil(async () => (await onDisk()) === ticked, { timeoutMsg: "the note on disk isn't the one shown" });
  });

  it("keeps the citation in a table cell when the cell is edited in live preview", async function () {
    await openNote("Callouts and tables.md", "live");
    await $(`${VIEW.live} .cm-table-widget`).scrollIntoView({ block: "center" });
    // Obsidian writes the table back from what its cells show, so anything Zite drew there would end up in the note.
    const at = await browser.execute((sel) => {
      const range = document.createRange();
      const text = document.querySelector(`${sel} .cm-table-widget td .table-cell-wrapper`)!.firstChild!;
      range.setStart(text, 0);
      range.setEnd(text, 3);
      const box = range.getBoundingClientRect();
      return { x: Math.round(box.x + 5), y: Math.round(box.y + box.height / 2) };
    }, VIEW.live);
    await browser.action("pointer").move(at).down().up().perform();
    await $(`${VIEW.live} .cm-table-widget .cm-content`).waitForExist();
    // The cell's own small editor holds one citation, but isn't a note with its own numbers and list.
    const drawnInCell = () => browser.execute((sel) => document.querySelectorAll(`${sel} .cm-table-widget [class^="zite-"]`).length, VIEW.live);
    expect(await drawnInCell()).toBe(0);
    await browser.keys(["x"]);
    const text = () => browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.getValue());
    await browser.waitUntil(async () => (await text()).includes("| xAttention"), { timeoutMsg: "the cell was never edited" });
    expect(await text()).toContain("| xAttention [Vaswani, NeurIPS, 2017](zotero://select/groups/4711/items/VASWANI7) | 2017 |");
    expect(await drawnInCell()).toBe(0);
  });

  it("numbers citations in a canvas card being edited, each with an editor of its own", async function () {
    await browser.executeObsidian(async ({ app }) => {
      const text = await app.vault.adapter.read("Callouts.md");
      const card = { x: 0, y: 0, width: 500, height: 400 };
      const nodes = [{ id: "text", type: "text", text, ...card }, { id: "file", type: "file", file: "Callouts.md", ...card, x: 600 }];
      const file = await app.vault.create("Cards.canvas", JSON.stringify({ nodes, edges: [] }));
      await app.workspace.getLeaf("tab").openFile(file);
    });
    for (const id of ["text", "file"]) {
      /** Edits the card once Obsidian has loaded it, which it does when the card is in view, and reads its numbers. */
      const numbers = () =>
        browser.executeObsidian(({ app }, id) => {
          const canvas = (app.workspace.getLeavesOfType("canvas")[0].view as any).canvas;
          const card = canvas.nodes.get(id);
          if (!card.isEditing) {
            canvas.zoomToBbox(card.getBBox());
            canvas.selectOnly(card);
            card.startEditing();
          }
          // The card is in a frame of its own, so look from its editor.
          const drawn: HTMLElement | undefined = card.child?.editor?.cm?.contentDOM;
          return drawn ? [...drawn.querySelectorAll(".zite-cite")].map((el) => el.textContent).join() : "";
        }, id);
      await browser.waitUntil(async () => (await numbers()) === "[1],[2],[3],[2]", { interval: 300, timeoutMsg: `the ${id} card never showed its numbers` });
    }
  });

  it("gives each citation the full reference as its tooltip", async function () {
    await openNote("Citations.md", "live");
    // Obsidian draws the tooltip from aria-label; whether its own hover code shows it is Obsidian's job.
    const labels = await browser.execute((sel) => [...document.querySelectorAll(`${sel} .zite-cite`)].map((el) => el.getAttribute("aria-label")), VIEW.live);
    expect(labels[0]).toContain(`1. ${WATSON}`);
    // A group lists every item it cites.
    expect(labels[1]).toContain("2. Shannon, C. E. A Mathematical Theory of Communication");
    expect(labels[1]).toContain("3. Jumper, John");
  });

  it("shows the highlighted text when hovering a citation of a highlight", async function () {
    await openNote("Citations.md", "live");
    // Hover once the highlight has loaded: its arrival redraws the citation, which takes down a card
    // opened on the old element.
    await waitForHighlight("HLFOLD01");
    await browser.executeObsidian(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    // The last citation in the note cites a highlight.
    const cites = await $$(`${VIEW.live} .zite-cite`);
    const cite = cites[cites.length - 1];
    // Scroll first and let it settle: a scroll takes the card down, as it should for a user.
    await cite.scrollIntoView({ block: "center" });
    await browser.pause(200);
    await cite.moveTo();
    const card = $(".zite-hover-card");
    await card.waitForDisplayed();
    await browser.waitUntil(async () => (await card.getText()).includes("AlphaFold greatly improves"), {
      timeoutMsg: "the highlight's text never appeared in the hover card",
    });
    expect(await card.getText()).toContain("Key claim");
  });

  it("follows the citation display setting without asking Zotero again", async function () {
    await openNote("Citations.md", "live");
    // The highlight loads apart from the items; let it finish so its requests aren't counted.
    await waitForHighlight("HLFOLD01");
    const before = fakeZotero().requests.length;
    await withPlugin("setCitationFormat", "parentheses");
    await browser.waitUntil(async () => (await citations("live"))[0] === "(1)");
    expect(await citations("live")).toEqual(["(1)", "(2, 3)", "(1)", "(4)", "(3)"]);
    expect(fakeZotero().requests.length).toBe(before);
  });

  it("numbers References as the citation style's list does, not as its citations do", async function () {
    await openNote("Citations.md", "live");
    await withPlugin("setStyle", "american-chemical-society");
    await withPlugin("setCitationFormat", "style");
    const numbers = async () => (await bibliographies("live"))[0]?.entries.map((e) => e.number).join();
    await browser.waitUntil(async () => (await numbers()) === "(1),(2),(3),(4)", { timeoutMsg: "References never took the style's numbers" });
    expect((await citations("live"))[0]).toBe("1");
  });

  it("shows the number once when the style writes it in the entry's text", async function () {
    await openNote("Citations.md", "live");
    await withPlugin("setStyle", "american-institute-of-physics");
    await withPlugin("setCitationFormat", "style");
    const entries = async () => (await bibliographies("live"))[0]?.entries ?? [];
    await browser.waitUntil(async () => (await entries()).map((e) => e.number).join() === "1,2,3,4", { timeoutMsg: "References never took the style's numbers" });
    expect((await entries())[1].text).toMatch(/^Shannon, C\. E\./);
  });

  it("formats a note in a style Zotero has to download first", async function () {
    await openNote("Citations.md", "live");
    fakeZotero().requests = [];
    await withPlugin("setStyle", "cell");
    await browser.waitUntil(async () => fakeZotero().count((r) => r.params.style === "cell") > 0);
    await waitForBibliography("live");
    expect(fakeZotero().count((r) => r.status !== 200)).toBe(0);
    expect(await $(".zite-bibliography-error").isExisting()).toBe(false);
  });

  it("lets one request download a style while others wait", async function () {
    await openNote("Citations.md", "live");
    fakeZotero().requests = [];
    await withPlugin("setStyle", "elife");
    // Two other notes opening at the same moment, one citing a single paper.
    const sizes = await browser.executeObsidian(async ({ app }) => {
      const { client } = (app as any).plugins.plugins.zite;
      const refs = (...keys: string[]) => keys.map((key) => ({ key, groupId: null }));
      const got = await Promise.all([client.fetch(refs("LOWRY051")), client.fetch(refs("LAEMMLI7", "SHANNON4"))]);
      return got.map((items: Map<string, unknown>) => items.size);
    });
    expect(sizes).toEqual([1, 2]);
    await waitForBibliography("live");
    expect(fakeZotero().count((r) => r.status !== 200)).toBe(0);
  });

  it("refetches in the new style and shows author-date citations", async function () {
    await openNote("Citations.md", "live");
    await withPlugin("setStyle", "apa");
    await withPlugin("setCitationFormat", "style");
    await browser.waitUntil(async () => (await citations("live"))[0] === "(Watson & Crick, 1953)", {
      timeoutMsg: `citations never switched to APA: ${JSON.stringify(await citations("live"))}`,
    });
    await waitForBibliography("live");
    const [bib] = await bibliographies("live");
    // Author-date bibliographies are unnumbered and sorted by author.
    expect(bib.entries.map((e) => e.number)).toEqual(["", "", "", ""]);
    expect(bib.entries.map((e) => e.text.split(",")[0])).toEqual(["Jumper", "Shannon", "Vaswani", "Watson"]);
  });
});
