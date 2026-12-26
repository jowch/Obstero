import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { unzipText } from "../../unzip.ts";
import { addEmbeds, notices, resetAll } from "../helpers.ts";

/** Runs the command and returns the files inside the Word document it saves at path. */
async function exportTo(path: string): Promise<Record<string, string>> {
  await browser.executeObsidianCommand("zite:export-word");
  await browser.waitUntil(async () => (await notices()).includes(`Saved ${path}.`), {
    timeoutMsg: `Zite never said it saved ${path}`,
  });
  return readDocx(path);
}

async function readDocx(path: string): Promise<Record<string, string>> {
  const base64 = await browser.executeObsidian(
    async ({ app, obsidian }, path) => obsidian.arrayBufferToBase64(await app.vault.adapter.readBinary(path)),
    path,
  );
  return unzipText(new Uint8Array(Buffer.from(base64, "base64")).buffer);
}

/** Exports the open note and returns its text up to the bibliography, a "|" between runs. */
async function noteText(path: string): Promise<string> {
  const xml = (await exportTo(path))["word/document.xml"];
  return [...xml.matchAll(/<w:t [^>]*>(.*?)<\/w:t>/g)].map((m) => m[1]).join("|").replace(/\|References\|.*/, "");
}

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Word's field codes, in order. */
const codes = (xml: string) => [...xml.matchAll(/<w:instrText[^>]*>(.*?)<\/w:instrText>/g)].map((m) => unescape(m[1]).trim());

describe("Export to Word", function () {
  beforeEach(async function () {
    await resetAll();
    // Showing the file would open the system's file manager over Obsidian.
    await browser.executeObsidian(({ app }) => {
      (app as any).showInFolder = () => {};
      document.querySelectorAll(".notice").forEach((el) => el.remove());
    });
    await obsidianPage.openFile("Exporting.md");
  });

  it("saves the note with Zotero's fields, its formatting and a bibliography", async function () {
    const files = await exportTo("Exporting.docx");
    expect(await notices()).not.toContain("Not included");
    const xml = files["word/document.xml"];
    const cited = codes(xml)
      .filter((code) => code.startsWith("ADDIN ZOTERO_ITEM CSL_CITATION "))
      .map((code) => JSON.parse(code.slice("ADDIN ZOTERO_ITEM CSL_CITATION ".length)).citationItems.map((i: any) => i.uris[0]));
    expect(cited).toEqual([
      ["http://zotero.org/users/0/items/WATSON53"],
      ["http://zotero.org/users/0/items/SHANNON4", "http://zotero.org/users/0/items/JUMPER21"],
      ["http://zotero.org/groups/4711/items/VASWANI7"],
    ]);
    expect(codes(xml)).toContain('HYPERLINK "https://example.org/a?b=1&c=2"');
    expect(codes(xml).at(-1)).toMatch(/^ADDIN ZOTERO_BIBL .* CSL_BIBLIOGRAPHY$/);
    expect(unescape(files["docProps/custom.xml"])).toContain("http://www.zotero.org/styles/nature");

    const text = [...xml.matchAll(/<w:t [^>]*>(.*?)<\/w:t>/g)].map((m) => unescape(m[1])).join("|");
    expect(text).toContain("Résumé ● 日本語");
    expect(text).toContain("References");
    expect(text).toContain("10|6| cells, $k_1$ is |high| or |low|:|$$\\frac{a}{b}$$");
    expect(text).toContain("☑ Done|☐ To do");
    expect(text).toContain("A remark.");
    expect(text).not.toContain("↩");
    expect(text).not.toContain("draft");
    expect(text).not.toContain("ZITECITE");
    expect(xml.match(/<w:highlight w:val="\w+"/g)).toEqual(['<w:highlight w:val="yellow"', '<w:highlight w:val="red"']);
    // Equations next to each other keep their own paragraphs.
    expect(xml).toMatch(/\$\$c % first<\/w:t><w:br\/><w:t xml:space="preserve">\+ e\$\$<\/w:t><\/w:r><\/w:p><w:p>.*\$\$d % last<\/w:t><w:br\/><w:t xml:space="preserve">\$\$</);
    expect(xml.match(/<w:tr>/g)).toHaveLength(3);
    expect(xml.match(/<w:tc>/g)).toHaveLength(6);
    expect(files["word/numbering.xml"]).toContain('<w:start w:val="3"/><w:numFmt w:val="decimal"/>');
  });

  it("keeps an earlier export, which may have been edited in Word", async function () {
    await exportTo("Exporting.docx");
    await browser.executeObsidian(({ app }) => app.vault.adapter.write("Exporting.docx", "edited"));
    await exportTo("Exporting 1.docx");
    expect(await browser.executeObsidian(({ app }) => app.vault.adapter.read("Exporting.docx"))).toBe("edited");
  });

  it("adds no bibliography when no citation could go out", async function () {
    await browser.executeObsidian(async ({ app }) => {
      await app.vault.create("Gone.md", "Lost [Gone, 1900](zotero://select/library/items/GONE2222).");
    });
    await obsidianPage.openFile("Gone.md");
    const xml = (await exportTo("Gone.docx"))["word/document.xml"];
    expect(codes(xml)).toEqual([]);
    expect(xml).not.toContain("References");
  });

  it("keeps the text after empty properties, and after a rule right below the properties", async function () {
    const cite = "[Watson, Nature, 1953](zotero://select/library/items/WATSON53)";
    for (const [name, top, text] of [
      ["Empty properties", "---\n---\n", "Start |(Watson, Nature, 1953)|End"],
      ["Rule below", "---\ntitle: hidden\n---\n---\n", "Start |(Watson, Nature, 1953)|End"],
    ]) {
      await browser.executeObsidian(async ({ app }, path, note) => void (await app.vault.create(path, note)), `${name}.md`, `${top}Start ${cite}\n\n---\n\nEnd\n`);
      await obsidianPage.openFile(`${name}.md`);
      expect(await noteText(`${name}.docx`)).toBe(text);
    }
  });

  it("keeps lists and headings that start with a citation Zotero doesn't have", async function () {
    const gone = "[Gone, 1900](zotero://select/library/items/GONE2222)";
    await browser.executeObsidian(
      async ({ app }, note) => void (await app.vault.create("Gone in lists.md", note)),
      `## ${gone}: heading\n\nBefore\n- ${gone}\n- ${gone}: colon\n- last ${gone}.\n`,
    );
    await obsidianPage.openFile("Gone in lists.md");
    const xml = (await exportTo("Gone in lists.docx"))["word/document.xml"];
    expect(await notices()).toContain("Gone, 1900");
    const paragraphs = [...xml.matchAll(/<w:p>(.*?)<\/w:p>/g)].map(([, p]) => [
      /<w:pStyle w:val="Heading/.test(p) ? "heading" : p.includes("<w:numPr>") ? "item" : "text",
      [...p.matchAll(/<w:t [^>]*>(.*?)<\/w:t>/g)].map((m) => m[1]).join(""),
    ]);
    expect(paragraphs).toEqual([["heading", ": heading"], ["text", "Before"], ["item", ""], ["item", ": colon"], ["item", "last."]]);
  });

  it("says which images and embeds it left out", async function () {
    await addEmbeds();
    const xml = (await exportTo("Embeds.docx"))["word/document.xml"];
    expect(await notices()).toContain("Not included: 2 PDFs, 1 audio file, 1 video, 1 web page, 4 images. Add what you need in Word.");
    const text = [...xml.matchAll(/<w:t [^>]*>(.*?)<\/w:t>/g)].map((m) => m[1]).join("|");
    // No file names, and none of the PDF viewer's toolbar.
    expect(text).toBe("One two three four end.|a |bold| link|After.");
  });

  it("opens the share sheet on a phone, and leaves no copy among the notes", async function () {
    // Stands in for the mobile app: its share sheet is native, so this checks only that Zite asks for it.
    const share = (method: string, ios = true) => browser.executeObsidian(({ app, obsidian }, method, ios) => {
      const w = window as any;
      w.shared = [];
      Object.assign(obsidian.Platform, { isMobileApp: true, isIosApp: ios });
      for (const name of ["shareOrOpenFile", "openWithDefaultApp"]) {
        (app as any)[name] = name === method ? (path: string) => {
          w.shared.push(path);
          if (w.shareError) throw new Error(w.shareError);
        } : undefined;
      }
    }, method, ios);
    const folder = ".obsidian/plugins/zite/export";
    const exportAndShare = async (name: string): Promise<string> => {
      await browser.executeObsidianCommand("zite:export-word");
      await browser.waitUntil(() => browser.execute(() => (window as any).shared.length > 0));
const [path] = await browser.execute(() => (window as any).shared as string[]);
      expect(path).toMatch(new RegExp(`^${folder}/\\d+/${name}$`));
      expect(await notices()).toContain(`Save or send ${name} from the share sheet.`);
      expect(await notices()).toContain("In Word on a computer, choose Zotero → Refresh");
      expect(await browser.executeObsidian(({ app }) => app.vault.getFiles().filter((f) => f.extension === "docx").length)).toBe(0);
      return path;
    };
    try {
      await share("shareOrOpenFile");
      const first = await exportAndShare("Exporting.docx");
      expect(Object.keys(await readDocx(first))).toContain("word/document.xml");
      // Obsidian 1.15's name for it.
      await share("openWithDefaultApp");
      const second = await exportAndShare("Exporting.docx");
      expect(second).not.toBe(first);
      // Obsidian reports a failure itself, but Zite mustn't call it a failed export if one gets through.
      await share("shareOrOpenFile");
      await browser.execute(() => void ((window as any).shareError = "no app"));
      await exportAndShare("Exporting.docx");
      expect(await notices()).toContain("Couldn't open the share sheet: no app");
      expect(await notices()).not.toContain("Export failed");
      // Without a method that shares a copy, the file goes beside the note as on a computer.
      await share("openWithDefaultApp", false);
      expect(Object.keys(await exportTo("Exporting.docx"))).toContain("word/document.xml");
      expect(await browser.execute(() => (window as any).shared.length)).toBe(0);
    } finally {
      await browser.executeObsidian(({ app, obsidian }) => {
        Object.assign(obsidian.Platform, { isMobileApp: false, isIosApp: false });
        delete (window as any).shareError;
        delete (app as any).shareOrOpenFile;
        delete (app as any).openWithDefaultApp;
      });
    }
  });

  it("leaves out the bibliography when its setting is off", async function () {
    const include = (on: boolean) => browser.executeObsidian(({ app }, on) => {
      (app as any).plugins.plugins.zite.settings.exportBibliography = on;
    }, on);
    await include(false);
    try {
      const xml = (await exportTo("Exporting.docx"))["word/document.xml"];
      expect(codes(xml).some((code) => code.includes("BIBL"))).toBe(false);
      expect(xml).not.toContain("References");
    } finally {
      await include(true);
    }
  });
});
