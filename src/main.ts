import { App, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, TFile } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { CitationIndex, indexCitations, itemId, parseItemUri } from "./citations.ts";
import { ItemCache } from "./cache.ts";
import { exportToGoogleDocs } from "./export.ts";
import { CitationModal } from "./modal.ts";
import { livePreviewExtension, processReadingSection, refreshCitations, renderBibliography } from "./render.ts";
import { ZoteroClient } from "./zotero.ts";

interface ObsteroSettings {
  style: string;
  bibliographyHeading: string;
}

const DEFAULT_SETTINGS: ObsteroSettings = {
  style: "nature",
  bibliographyHeading: "References",
};

export default class ObsteroPlugin extends Plugin {
  settings: ObsteroSettings = DEFAULT_SETTINGS;
  client!: ZoteroClient;
  cache!: ItemCache;
  /** Citation order last used in reading view, per file, to spot sections numbered with a stale order */
  private readingOrder = new Map<string, string>();
  private rerenderTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.client = new ZoteroClient(() => this.settings.style);
    this.cache = new ItemCache(this.client);

    this.registerEditorExtension(livePreviewExtension(this.cache, () => this.settings.bibliographyHeading));
    this.registerMarkdownPostProcessor((el, ctx) => this.postProcess(el, ctx.sourcePath, ctx.getSectionInfo(el)));
    this.registerEvent(this.cache.on("updated", () => this.refreshViews()));

    this.addCommand({
      id: "insert-citation",
      name: "Insert citation",
      editorCallback: (editor) => new CitationModal(this.app, this.client, editor).open(),
    });
    this.addCommand({
      id: "export-google-docs",
      name: "Export to Google Docs",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportGoogleDocs(file);
        return true;
      },
    });
    this.addCommand({
      id: "refresh-citations",
      name: "Reload citations from Zotero",
      callback: () => this.cache.clear(),
    });

    this.addSettingTab(new ObsteroSettingTab(this.app, this));
  }

  private postProcess(
    el: HTMLElement,
    sourcePath: string,
    info: { text: string; lineStart: number; lineEnd: number } | null,
  ): void {
    const hasCitations = el.querySelector('a[href^="zotero://select/"]') !== null;
    let index: CitationIndex;
    if (info) {
      index = indexCitations(info.text);
      const order = index.items.map(itemId).join(",");
      const previous = this.readingOrder.get(sourcePath);
      this.readingOrder.set(sourcePath, order);
      if (previous !== undefined && previous !== order) this.scheduleReadingRerender();
    } else {
      // Embeds and hover previews have no note text; number the citations they show on their own.
      const hrefs = Array.from(el.querySelectorAll("a"))
        .map((a) => a.getAttr("href") ?? "")
        .filter((h) => h.startsWith("zotero://select/"));
      index = indexCitations(hrefs.map((h) => `[x](${h})`).join("\n"));
    }
    if (hasCitations) processReadingSection(el, index, this.cache, parseItemUri);

    if (info && index.items.length && isLastSection(info)) {
      this.cache.request(index.items);
      el.appendChild(renderBibliography(index, this.cache, this.settings.bibliographyHeading));
    }
  }

  private scheduleReadingRerender(): void {
    if (this.rerenderTimer !== null) return;
    this.rerenderTimer = window.setTimeout(() => {
      this.rerenderTimer = null;
      this.rerenderReadingViews();
    }, 50);
  }

  private rerenderReadingViews(): void {
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.getMode() === "preview") view.previewMode.rerender(true);
    });
  }

  private refreshViews(): void {
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      const cm = (view.editor as unknown as { cm?: EditorView }).cm;
      cm?.dispatch({ effects: refreshCitations.of(null) });
    });
    this.rerenderReadingViews();
  }

  private async exportGoogleDocs(file: TFile): Promise<void> {
    const notice = new Notice("Exporting for Google Docs…", 0);
    try {
      const result = await exportToGoogleDocs(
        this.app,
        file,
        this.cache,
        this.settings.style,
        () => this.client.zoteroVersion,
      );
      notice.hide();
      let msg =
        `Saved ${result.path}. Upload it to Google Drive, open it with Google Docs, ` +
        `then choose Zotero → Refresh.`;
      if (result.missing.length) msg += `\n\nNot found in Zotero, left out: ${result.missing.join("; ")}`;
      new Notice(msg, 15000);
      const created = this.app.vault.getAbstractFileByPath(result.path);
      const showInFolder = (this.app as unknown as { showInFolder?: (p: string) => void }).showInFolder;
      if (created && showInFolder) showInFolder.call(this.app, result.path);
    } catch (e) {
      notice.hide();
      new Notice(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.cache.clear();
  }
}

function isLastSection(info: { text: string; lineEnd: number }): boolean {
  const lines = info.text.split("\n");
  return lines.slice(info.lineEnd + 1).every((l) => l.trim() === "");
}

class ObsteroSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: ObsteroPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Citation style")
      .setDesc(
        "Zotero style ID used for the bibliography and for Google Docs export, such as nature, apa or cell. Find IDs at zotero.org/styles.",
      )
      .addText((text) =>
        text.setValue(this.plugin.settings.style).onChange(async (value) => {
          this.plugin.settings.style = value.trim() || DEFAULT_SETTINGS.style;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl).setName("Bibliography heading").addText((text) =>
      text.setValue(this.plugin.settings.bibliographyHeading).onChange(async (value) => {
        this.plugin.settings.bibliographyHeading = value;
        await this.plugin.saveSettings();
      }),
    );
  }
}
