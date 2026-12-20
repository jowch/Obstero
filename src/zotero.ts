import { type RequestUrlResponse, requestUrl } from "obsidian";
import { type ItemRef, itemId } from "./citations.ts";
import { TimeoutError, withTimeout } from "./timeout.ts";
import { type CslItem, ZoteroError, type ZoteroItem } from "./csl.ts";
import type { StyleCitation } from "./display.ts";
import { type AnnotationData, type AnnotationInfo, toAnnotations } from "./annotations.ts";
import { AnnotationIndex, type RawAnnotation } from "./annotationindex.ts";
import {
  type KeyAccess,
  WEB_BASE,
  type ZoteroSource,
  canReadGroup,
  cslIsNote,
  parseKeyAccess,
  styleUrl,
  webError,
  webPath,
} from "./webapi.ts";

interface ApiItem {
  key: string;
  version?: number;
  library: { type: "user" | "group"; id: number };
  data: AnnotationData & { dateModified?: string };
  csljson?: string | CslItem | CslItem[];
  bib?: string;
  citation?: string;
}

/** An item from a library listing, with the time Zotero last changed it */
export interface LibraryItem {
  item: ZoteroItem;
  dateModified: string;
}

const BASE = "http://localhost:23119/api";
/** Which API a request goes to */
export type Target = "local" | "web";

export interface ClientOptions {
  getStyle: () => string;
  getSource: () => ZoteroSource;
  /** The web API key, or null if none is set */
  getApiKey: () => string | null;
}
/**
 * Zotero answers in milliseconds when it is ready, but the first formatted-bibliography request
 * after it starts can hang with no answer at all. Give up after this long and treat it like
 * Zotero being away, so the status ping and retry recover it. Slow requests get longer: 50
 * formatted entries in a style Zotero must first download, or a 1,000-item library page, can take
 * a while without being stuck.
 */
const REQUEST_TIMEOUT_MS = 15000;
const SLOW_TIMEOUT_MS = 30000;
/** How long formatting from the web waits for the style's CSL file */
const STYLE_TIMEOUT_MS = 5000;
/** The longest Backoff or Retry-After a web request waits out before failing instead */
const MAX_WAIT_MS = 30000;
const SKIP_TYPES = new Set(["attachment", "note", "annotation"]);

/** The Zotero app took too long: it may be running but stuck on one request, as it can be right after it starts. */
class LocalTimeout extends ZoteroError {
  constructor(message: string) {
    super(message, "unreachable");
  }
}

/** The error to show when the Zotero app and the web API both failed. */
function bothFailed(web: unknown): unknown {
  if (!(web instanceof ZoteroError)) return web;
  // The app is away, so this counts as Zotero unavailable, and is tried again when the app is back,
  // even if the web refused (say, a group the key can't read).
  return new ZoteroError(`The Zotero app isn't reachable, and reading from zotero.org failed too: ${web.message}`, "unreachable");
}

/** Seconds the web API asked clients to wait, from Backoff or, on 429 and 503, Retry-After. */
function waitSeconds(res: RequestUrlResponse): number {
  const backoff = Number(header(res, "Backoff"));
  const retry = res.status === 429 || res.status === 503 ? Number(header(res, "Retry-After")) : NaN;
  return Math.max(Number.isFinite(backoff) ? backoff : 0, Number.isFinite(retry) ? retry : 0);
}


/** How long a warm-up request may take before the app counts as still cold */
const WARM_TIMEOUT_MS = 5000;

/** How long to wait after a 429 or 503 that didn't say */
const DEFAULT_WAIT_MS = 5000;

/** How long a formatted request waits on a warm-up before asking the web instead */
const WARM_WAIT_MS = 2000;

export class ZoteroClient {
  zoteroVersion = "";
  /** Identifies the Zotero instance (Zotero 10+), so cached versions from another profile are not trusted */
  serverId: string | null = null;

  /** In auto mode, the API that answered last; requests go there first */
  private active: Target = "local";
  /** What the current API key can read, looked up once per key */
  private keyAccess: { key: string; access: Promise<KeyAccess> } | null = null;
  /** Highlights searched through the web API, which can't search annotation text itself */
  /** Each web attachment's parent item ("<library>:<key>"), so searches while highlights download ask once */
  private webParents = new Map<string, string | null>();
  private webAnnotations = new AnnotationIndex({
    annotationVersions: (groupId, since) => this.annotationVersions(groupId, since),
    annotationPage: (groupId, start, limit) => this.annotationPage(groupId, start, limit),
    annotationItems: (groupId, keys) => this.annotationItems(groupId, keys),
  });
  private switchListeners = new Set<(target: Target) => void>();
  /** Counts moves between the app and the web, so a reader can tell one happened even if it moved back */
  private switches = 0;
  private warmListeners = new Set<() => void>();
  /** Until when the web API asked Zite to send nothing (Backoff, Retry-After), as Date.now() */
  private webPausedUntil = 0;
  /** The user the current API key belongs to, once looked up */
  private webUserId: number | null = null;
  /** Answers that came from the web API */
  private webResponses = new WeakSet<RequestUrlResponse>();
  /** Whether each style is a note style, read from its CSL file, by style ID */
  private noteStyles = new Map<string, Promise<boolean | null>>();
  /**
   * False at start and from auto mode's return to the app until the app formats something: just
   * after Zotero starts, its first formatted request can hang for a minute, so those go to the web
   * meanwhile (in auto mode with a key).
   */
  private localWarm = false;
  /** The web formatted something in the app's stead, so warm-up listeners should fetch from the app again */
  private webStoodIn = false;
  /** The warm-up request out, settling when it does */
  private warming: Promise<void> | null = null;
  /** A warm-up that a formatted request already waited out */
  private warmMissed: Promise<void> | null = null;
  /** When the app last counted as warm, and how long to wait before warming it again after it stuck once more */
  private warmedAt = 0;
  private warmBackoff = 0;
  private warmNotBefore = 0;
  /** The library of the last formatted request, which the warm-up formats from */
  private formattedLibrary = "/users/0";

  constructor(private options: ClientOptions) {}

  private getStyle(): string {
    return this.options.getStyle();
  }

  /** Where requests go now: always local or web, or in auto mode the one that answered last. */
  target(): Target {
    const source = this.options.getSource();
    if (source === "auto") return this.options.getApiKey() ? this.active : "local";
    return source;
  }

  /** Back on the app after the web, but it hasn't formatted anything yet (formatted entries still come from the web). */
  isWarming(): boolean {
    return this.target() === "local" && !this.localWarm && this.canUseWeb();
  }

  /** Hears when the app, back in use after the web, has warmed up, so items can come from it again. */
  onWarm(listener: () => void): () => void {
    this.warmListeners.add(listener);
    return () => this.warmListeners.delete(listener);
  }

  /** Hears when auto mode moves between the Zotero app and the web API. */
  onSwitch(listener: (target: Target) => void): () => void {
    this.switchListeners.add(listener);
    return () => this.switchListeners.delete(listener);
  }

  /** Forgets the key lookup, web annotations and which API answered last, after a settings change. */
  reset(): void {
    this.keyAccess = null;
    this.noteStyles.clear();
    // Start over as at load: cold until the app formats something, with the web standing in meanwhile.
    this.localWarm = false;
    this.webStoodIn = false;
    this.warmBackoff = 0;
    this.warmNotBefore = 0;
    this.webUserId = null;
    this.webPausedUntil = 0;
    this.clearWebAnnotations();
    this.setActive("local");
  }

  private setActive(target: Target): void {
    if (target === this.active) return;
    this.active = target;
    this.switches++;
    if (target === "web") this.webStoodIn = true;
    // Zotero away: when it comes back, it is a new start, so its warm-up starts afresh.
    if (target === "web") {
      this.warmBackoff = 0;
      this.warmNotBefore = 0;
    }
    this.switchListeners.forEach((l) => l(target));
  }

  private async get(path: string, params: Record<string, string>, slow = false): Promise<ApiItem[]> {
    const res = await this.request(path, params, {}, slow);
    return res.json as ApiItem[];
  }

  /**
   * Sends a GET and turns failures into ZoteroErrors, including no answer within the timeout
   * (longer for slow requests: formatted entries and 1,000-item library pages). A 304 is
   * returned, not thrown.
   */
  private async request(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string> = {},
    slow = false,
  ): Promise<RequestUrlResponse> {
    const target = this.target();
    if (target === "web") return this.sendWeb(path, params, headers, slow);
    // Only formatted entries go to the web in the app's stead: the picker's pages must match the app's versions.
    const formatted = params.include?.includes("bib") ?? false;
    if (formatted) this.formattedLibrary = libraryOf(path);
    if (formatted && !this.localWarm && this.canUseWeb()) {
      // A warm app answers the warm-up in milliseconds: give it a moment before asking the web,
      // so a start with Zotero already running doesn't fetch everything twice.
      this.warmUp();
      const warming = this.warming;
      // Once one request has waited this warm-up out, the rest go straight to the web.
      if (warming && warming !== this.warmMissed) {
        const timedOut = await Promise.race([
          warming.then(() => false),
          new Promise<boolean>((resolve) => window.setTimeout(() => resolve(true), WARM_WAIT_MS)),
        ]);
        if (timedOut) this.warmMissed = warming;
      }
    }
    /** The web's answer when it stood in for a cold app and failed, so it isn't asked twice */
    let standInError: unknown = undefined;
    if (formatted && !this.localWarm && this.canUseWeb()) {
      // Set before asking: the warm-up may land while the web answers, and should still refetch.
      this.webStoodIn = true;
      try {
        return await this.sendWeb(path, params, withoutVersion(headers), slow);
      } catch (web) {
        // The web is no help: ask the app after all.
        standInError = web;
      }
    }
    try {
      const res = await this.sendLocal(path, params, headers, slow);
      // The app formatted this one: it is warm, whatever the warm-up request is doing.
      if (formatted) this.markWarm();
      return res;
    } catch (e) {
      if (!this.canFallBack(e)) throw e;
      // Zotero away: this request and the ones after it go to the web. Zotero running but stuck on
      // this one (a timeout while it still answers a ping): only this one does, and Zite stays.
      const away = await this.shouldFallBack(e);
      if (!away && !formatted) throw e;
      if (standInError !== undefined) throw away ? bothFailed(standInError) : e;
      let res;
      if (formatted) this.webStoodIn = true;
      try {
        res = await this.sendWeb(path, params, withoutVersion(headers), slow);
      } catch (web) {
        throw away ? bothFailed(web) : e;
      }
      if (away) this.setActive("web");
      // Stuck on a formatted request while answering pings: send the next ones to the web too,
      // until the app formats again.
      else if (formatted) {
        // Warm for a one-item request but stuck again on real ones: back off before warming (and
        // refetching everything) again, or the two would loop.
        if (Date.now() - this.warmedAt < 120_000) {
          this.warmBackoff = Math.min(Math.max(this.warmBackoff * 2, 60_000), 600_000);
          this.warmNotBefore = Date.now() + this.warmBackoff;
        }
        this.warmUp();
      }
      return res;
    }
  }

  /**
   * Whether a failed local request should go to the web. A timeout alone isn't enough: the app can
   * hang on one formatted request just after it starts while answering a ping at once, and then it
   * is running and stays in use.
   */
  private async shouldFallBack(e: unknown): Promise<boolean> {
    if (!this.canFallBack(e)) return false;
    if (!(e instanceof LocalTimeout)) return true;
    try {
      await this.sendLocal("/users/0/items/top", { limit: "1" }, {}, false);
      return false;
    } catch {
      return true;
    }
  }

  private canFallBack(e: unknown): boolean {
    // Only Zotero not answering: an app with its local API off or too old says so instead.
    return this.canUseWeb() && e instanceof ZoteroError && e.kind === "unreachable";
  }

  /** Auto mode with a key: the web can stand in for the app. */
  private canUseWeb(): boolean {
    return this.options.getSource() === "auto" && !!this.options.getApiKey();
  }

  /** The app formatted something: use it again, and refetch what the web formatted meanwhile. */
  private markWarm(): void {
    if (this.localWarm || this.target() !== "local") return;
    this.localWarm = true;
    this.warmedAt = Date.now();
    if (!this.webStoodIn) return;
    this.webStoodIn = false;
    // Entries formatted by the web meanwhile, and items the web didn't have yet, come from the
    // app now: tell listeners so they fetch again.
    this.warmListeners.forEach((l) => l());
  }

  /** Sends one formatted request to the app in the background, so it is warm before Zite relies on it. */
  private warmUp(): void {
    this.localWarm = false;
    if (this.warming || Date.now() < this.warmNotBefore) return;
    // The same formatting a real fetch asks for: Zotero can answer bib alone at once and still hang
    // on its first citation.
    // In a library Zite formats items from: an empty personal library would answer at once, cold or not.
    const params = { limit: "1", include: "data,csljson,bib,citation", style: this.getStyle() };
    const warmed = () => this.markWarm();
    // A short timeout: a cold app (or one not listening yet) is tried again at the next probe, 15 s on,
    // rather than this one request holding the warm-up for 30 s.
    this.warming = this.sendLocal(`${this.formattedLibrary}/items/top`, params, {}, WARM_TIMEOUT_MS)
      .finally(() => (this.warming = null))
      .then(warmed, (e: unknown) => {
        // Still cold if it timed out: the next ping tries again, and the web serves meanwhile. An error
        // answer means the app is up, and its errors are better seen than hidden by the web.
        // A refused connection (Zotero closed again) isn't an answer either.
        if (e instanceof ZoteroError && e.kind !== "unreachable") warmed();
      });
  }

  private async sendLocal(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
    /** true for the long timeout, or a timeout in ms */
    slow: boolean | number,
  ): Promise<RequestUrlResponse> {
    const url = `${BASE}${path}?${new URLSearchParams(params)}`;
    const send = () => requestUrl({ url, headers: { "Zotero-Allowed-Request": "1", ...headers }, throw: false });
    const timeoutMs = typeof slow === "number" ? slow : slow ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    let res;
    try {
      // A timed-out request cannot be cancelled (requestUrl takes no AbortSignal); its late answer
      // is dropped. Retries follow the backoff, so at most one copy goes out per step.
      res = await withTimeout(send(), timeoutMs);
    } catch (e) {
      if (e instanceof TimeoutError) {
        throw new LocalTimeout(`Zotero did not answer within ${timeoutMs / 1000} s. It may still be starting up.`);
      }
      throw new ZoteroError(
        "Could not reach Zotero. Make sure Zotero is running and its local API is on (Settings → Advanced → Allow other applications on this computer to communicate with Zotero).",
        "unreachable",
      );
    }
    // The local API answers 403 to everything when it is turned off; it has no per-library permissions.
    if (res.status === 403) {
      throw new ZoteroError(
        "Zotero's local API is off. Turn it on in Zotero: Settings → Advanced → Allow other applications on this computer to communicate with Zotero.",
        "api-off",
      );
    }
    if (res.status === 501) {
      throw new ZoteroError(
        "This version of Zotero does not support the local API Zite needs. Update to Zotero 7 or later.",
        "unsupported",
      );
    }
    if (res.status !== 200 && res.status !== 304) {
      throw new ZoteroError(
        `Zotero returned ${res.status}: ${res.text.slice(0, 200)}. Run “Reload citations from Zotero” to try again.`,
      );
    }
    this.zoteroVersion = header(res, "X-Zotero-Version") ?? this.zoteroVersion;
    this.serverId = header(res, "Zotero-Server-ID") ?? this.serverId;
    return res;
  }

  /** Sends a GET to the web API with the API key, turning failures into ZoteroErrors like sendLocal. */
  private async sendWeb(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
    slow: boolean,
  ): Promise<RequestUrlResponse> {
    const key = this.options.getApiKey();
    if (!key) {
      throw new ZoteroError("Add a Zotero API key in Zite's settings to read your library from the web.", "api-off");
    }
    // Set to the app alone: nothing goes to zotero.org, not even a download started before.
    if (this.options.getSource() === "local") {
      throw new ZoteroError("Zite is set to read from the Zotero app only.", "api-off");
    }
    const access = await this.access(key);
    const send = async () => {
      await this.waitForWeb();
      const res = await this.sendWebRaw(webPath(path, access.userId), params, headers, key, slow);
      this.webResponses.add(res);
      this.noteWait(res);
      return res;
    };
    let res = await send();
    // Rate limited (several highlight pages at once, say): wait as asked (a few seconds if it didn't
    // say), if briefly, and try once more.
    if (res.status === 429 || res.status === 503) {
      if (this.webPausedUntil <= Date.now()) this.webPausedUntil = Date.now() + DEFAULT_WAIT_MS;
      res = await send();
    }
    if (res.status !== 200 && res.status !== 304) {
      // The key's access may have changed on zotero.org: look it up again next time.
      if (res.status === 403 && !path.startsWith("/groups/")) this.keyAccess = null;
      throw webError(res.status, res.text, path);
    }
    return res;
  }

  /** Waits out a short pause the web API asked for, or fails if it is long. */
  private async waitForWeb(): Promise<void> {
    const pause = this.webPausedUntil - Date.now();
    if (pause > MAX_WAIT_MS) {
      throw new ZoteroError("Zotero's web API asked Zite to wait a while. Zite will try again later.", "unreachable");
    }
    // A short pause is waited out, so a long load (every annotation, a big library) can go on.
    if (pause > 0) await new Promise((resolve) => window.setTimeout(resolve, pause));
  }

  /** Remembers a Backoff or Retry-After the web API sent. */
  private noteWait(res: RequestUrlResponse): void {
    const wait = waitSeconds(res);
    if (wait > 0) this.webPausedUntil = Math.max(this.webPausedUntil, Date.now() + wait * 1000);
  }

  private async sendWebRaw(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
    key: string,
    slow: boolean,
  ): Promise<RequestUrlResponse> {
    const query = new URLSearchParams(params).toString();
    const url = `${WEB_BASE}${path}${query ? `?${query}` : ""}`;
    const send = () =>
      requestUrl({ url, headers: { "Zotero-API-Key": key, "Zotero-API-Version": "3", ...headers }, throw: false });
    const timeoutMs = slow ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    try {
      return await withTimeout(send(), timeoutMs);
    } catch (e) {
      if (e instanceof TimeoutError) {
        throw new ZoteroError(`Zotero's web API did not answer within ${timeoutMs / 1000} s.`, "unreachable");
      }
      throw new ZoteroError("Could not reach Zotero's web API. Check your internet connection.", "unreachable");
    }
  }

  /** Who the API key belongs to and what it reads, asked once per key. */
  private access(key: string): Promise<KeyAccess> {
    if (this.keyAccess?.key !== key) {
      // Another key may be another user: what was read with the old one doesn't carry over.
      if (this.keyAccess) this.clearWebAnnotations();
      const access = this.waitForWeb()
        .then(() => this.sendWebRaw("/keys/current", {}, {}, key, false))
        .then((res) => {
        this.noteWait(res);
        if (res.status !== 200) throw webError(res.status, res.text, "/keys/current");
        const parsed = parseKeyAccess(res.json);
        // A lookup overtaken by reset() or a newer key changes nothing here.
        if (this.keyAccess?.access !== access) return parsed;
        // Only a different known user: the first lookup must not throw away the load that asked for it.
        if (this.webUserId !== null && this.webUserId !== parsed.userId) this.clearWebAnnotations();
        this.webUserId = parsed.userId;
        return parsed;
      });
      // A failed lookup is asked again next time, rather than remembered.
      access.catch(() => {
        if (this.keyAccess?.access === access) this.keyAccess = null;
      });
      this.keyAccess = { key, access };
    }
    return this.keyAccess.access;
  }

  private convert(api: ApiItem, groupId: string | null): ZoteroItem | null {
    if (SKIP_TYPES.has(api.data.itemType)) return null;
    let csl = api.csljson;
    if (typeof csl === "string") {
      try {
        csl = JSON.parse(csl) as CslItem | CslItem[];
      } catch {
        return null;
      }
    }
    if (Array.isArray(csl)) csl = csl[0];
    if (!csl) return null;
    return {
      ref: { groupId, key: api.key },
      libraryPath: `${api.library.type === "group" ? "groups" : "users"}/${api.library.id}`,
      csl,
      bibHtml: api.bib ? cleanBib(api.bib) : "",
      citation: api.citation ? cleanCitation(api.citation) : undefined,
      itemType: api.data.itemType,
    };
  }

  private libraryPath(groupId: string | null): string {
    return groupId ? `/groups/${groupId}` : "/users/0";
  }

  /**
   * In auto mode, while reading from the web or warming the app up: asks the app alone (never the
   * web) and moves back to it if it answers. Cheap enough to run often.
   */
  async probeLocal(): Promise<boolean> {
    if (!this.canUseWeb()) return false;
    try {
      await this.sendLocal("/users/0/items/top", { limit: "1" }, {}, false);
    } catch {
      return false;
    }
    if (this.active === "web" || !this.localWarm) this.warmUp();
    this.setActive("local");
    return true;
  }

  /**
   * One tiny request: resolves if Zotero is usable, throws ZoteroError if not. In auto mode it asks
   * the app first, then the web API, and moves later requests to whichever answered.
   */
  async ping(): Promise<void> {
    const params = { limit: "1" };
    if (this.options.getSource() === "web") {
      await this.sendWeb("/users/0/items/top", params, {}, false);
      return;
    }
    // In auto mode, try the Zotero app first even while on the web, so Zite goes back once it opens.
    const appAnswered = () => {
      if ((this.active === "web" || !this.localWarm) && this.canUseWeb()) this.warmUp();
      this.setActive("local");
    };
    try {
      await this.sendLocal("/users/0/items/top", params, {}, false);
      appAnswered();
    } catch (e) {
      if (!this.canFallBack(e)) throw e;
      // A slow answer alone doesn't make the app gone: shouldFallBack asks it once more, and if it
      // answers then, it is running.
      if (!(await this.shouldFallBack(e))) {
        appAnswered();
        return;
      }
      try {
        await this.sendWeb("/users/0/items/top", params, {}, false);
      } catch (web) {
        throw bothFailed(web);
      }
      this.setActive("web");
    }
  }

  /**
   * The version of every top-level item in a library, keyed by item key, with the library's version.
   * Returns null when nothing changed since sinceVersion.
   */
  async versions(
    groupId: string | null,
    sinceVersion: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null> {
    const res = await this.request(
      `${this.libraryPath(groupId)}/items/top`,
      { format: "versions" },
      sinceVersion === null ? {} : { "If-Modified-Since-Version": String(sinceVersion) },
    );
    if (res.status === 304) return null;
    const version = Number(header(res, "Last-Modified-Version"));
    return { version: Number.isFinite(version) ? version : null, versions: res.json as Record<string, number> };
  }

  /** One page of a library's top-level items, with CSL-JSON, oldest first so pages stay stable as items are added. */
  /** keys lists every item Zotero sent, including standalone notes and attachments left out of items. */
  async topItems(
    groupId: string | null,
    start: number,
    limit: number,
  ): Promise<{ items: LibraryItem[]; keys: string[] }> {
    const res = await this.request(
      `${this.libraryPath(groupId)}/items/top`,
      {
        include: "data,csljson",
        sort: "dateAdded",
        direction: "asc",
        start: String(start),
        limit: String(limit),
      },
      {},
      true,
    );
    const api = res.json as ApiItem[];
    return { items: this.convertAll(api, groupId), keys: api.map((a) => a.key) };
  }

  /**
   * Whether item versions change on local edits. From Zotero 10 they do; before that they are
   * synced versions that only move when Zotero syncs.
   */
  server(): { id: string | null; localVersions: boolean; switches: number } {
    // The web API's versions move on every synced change. Its own ID keeps the picker from reusing
    // versions from the Zotero app, which count differently.
    // Unknown (null) until the key's user is known, so the ID never changes from a placeholder.
    if (this.target() === "web") {
      return { id: this.webUserId === null ? null : `web:${this.webUserId}`, localVersions: true, switches: this.switches };
    }
    // Zotero before 10 sends no ID; "local" still tells it apart from the web.
    // Until the app has answered, the ID is unknown (null), so it never changes from a placeholder.
    return {
      id: this.serverId ?? (this.zoteroVersion ? "local" : null),
      localVersions: parseInt(this.zoteroVersion, 10) >= 10,
      switches: this.switches,
    };
  }

  /** The most recently modified top-level items, newest first. */
  async recentItems(groupId: string | null, limit: number): Promise<LibraryItem[]> {
    const res = await this.request(`${this.libraryPath(groupId)}/items/top`, {
      include: "data,csljson",
      sort: "dateModified",
      direction: "desc",
      limit: String(limit),
    });
    return this.convertAll(res.json as ApiItem[], groupId);
  }

  /** Items by key with CSL-JSON but no formatted entry, which is cheaper than fetch(). */
  async items(groupId: string | null, keys: string[]): Promise<LibraryItem[]> {
    const out: LibraryItem[] = [];
    for (let i = 0; i < keys.length; i += 50) {
      const chunk = keys.slice(i, i + 50);
      const res = await this.request(`${this.libraryPath(groupId)}/items`, {
        itemKey: chunk.join(","),
        include: "data,csljson",
        limit: String(chunk.length),
      });
      out.push(...this.convertAll(res.json as ApiItem[], groupId));
    }
    return out;
  }

  private convertAll(api: ApiItem[], groupId: string | null): LibraryItem[] {
    const out: LibraryItem[] = [];
    for (const a of api) {
      const item = this.convert(a, groupId);
      if (item) out.push({ item, dateModified: a.data.dateModified ?? "" });
    }
    return out;
  }

  async groups(): Promise<{ id: string; name: string }[]> {
    const groups: { id: string; name: string }[] = [];
    const seen = new Set<string>();
    // The web API sends at most 100 a page, so page until a page brings nothing new.
    for (let start = 0; ; ) {
      const page = (await this.get("/users/0/groups", { start: String(start), limit: "100" })) as unknown as {
        id: number;
        data: { name: string };
      }[];
      const before = seen.size;
      for (const g of page) {
        const id = String(g.id);
        if (seen.has(id)) continue;
        seen.add(id);
        groups.push({ id, name: g.data.name });
      }
      if (seen.size === before || page.length < 100) break;
      start += page.length;
    }
    // The web API lists every group the user is in, but a key may read only some of them.
    if (this.target() !== "web") return groups;
    const key = this.options.getApiKey();
    if (!key) return groups;
    const access = await this.access(key);
    return groups.filter((g) => canReadGroup(access, g.id));
  }

  /**
   * Annotations by key, with the item each one's file belongs to. Keys Zotero does not return
   * (deleted, trashed, or not annotations) are left out.
   */
  async annotations(refs: ItemRef[]): Promise<Map<string, AnnotationInfo>> {
    const out = new Map<string, AnnotationInfo>();
    for (const [groupId, keys] of byLibrary(refs)) {
      for (let i = 0; i < keys.length; i += 50) {
        const chunk = keys.slice(i, i + 50);
        const api = await this.get(`${this.libraryPath(groupId)}/items`, {
          itemKey: chunk.join(","),
          include: "data",
          limit: String(chunk.length),
        });
        for (const a of await this.withParents(groupId, api)) out.set(itemId(a.ref), a);
      }
    }
    return out;
  }

  /** Annotations whose text or comment contains every word of the query, in one library. */
  async searchAnnotations(groupId: string | null, query: string, limit: number): Promise<AnnotationInfo[]> {
    if (this.target() === "web") return this.searchWebAnnotations(groupId, query, limit);
    const params = {
      itemType: "annotation",
      q: query,
      // Searches fields, tags, notes and annotation text and comments, but not full text. Only the
      // local API has this mode, so this request goes there alone, never through request()'s fallback.
      qmode: "fields",
      include: "data",
      limit: String(limit),
    };
    let res;
    try {
      res = await this.sendLocal(`${this.libraryPath(groupId)}/items`, params, {}, false);
    } catch (e) {
      if (!(await this.shouldFallBack(e))) throw e;
      try {
        // Make sure the web answers at all before moving to it.
        await this.sendWeb("/users/0/items/top", { limit: "1" }, {}, false);
      } catch (web) {
        throw bothFailed(web);
      }
      // Move now: the search can take minutes, and the app may be back by its end.
      this.setActive("web");
      return this.searchWebAnnotations(groupId, query, limit);
    }
    return this.withParents(groupId, res.json as ApiItem[]);
  }

  /** Stops background work (a highlight download) and drops listeners, when the plugin unloads. */
  destroy(): void {
    this.webAnnotations.destroy();
    this.webParents.clear();
    this.switchListeners.clear();
    this.warmListeners.clear();
  }

  /** Hears when a download of annotations from the web gets further or ends. */
  onAnnotationProgress(listener: () => void): () => void {
    return this.webAnnotations.onProgress(listener);
  }

  /** How far the first download of annotations from the web has got, or null if none is under way. */
  annotationLoading(): { loaded: number; total: number | null } | null {
    return this.webAnnotations.loading();
  }

  /** The web API doesn't search annotation text, so search a copy of every annotation here. */
  private async searchWebAnnotations(groupId: string | null, query: string, limit: number): Promise<AnnotationInfo[]> {
    return this.withParents(groupId, await this.webAnnotations.search(groupId, query, limit), true);
  }

  private async annotationVersions(
    groupId: string | null,
    sinceVersion: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null> {
    // Always the web API, even if auto mode moves back to the app meanwhile: this index holds web versions.
    const res = await this.sendWeb(
      `${this.libraryPath(groupId)}/items`,
      { itemType: "annotation", format: "versions" },
      sinceVersion === null ? {} : { "If-Modified-Since-Version": String(sinceVersion) },
      false,
    );
    if (res.status === 304) return null;
    const version = Number(header(res, "Last-Modified-Version"));
    return { version: Number.isFinite(version) ? version : null, versions: res.json as Record<string, number> };
  }

  private async annotationPage(groupId: string | null, start: number, limit: number): Promise<RawAnnotation[]> {
    const res = await this.sendWeb(
      `${this.libraryPath(groupId)}/items`,
      { itemType: "annotation", include: "data", start: String(start), limit: String(limit) },
      {},
      true,
    );
    return (res.json as ApiItem[]).filter((a) => a.data.itemType === "annotation");
  }

  private async annotationItems(groupId: string | null, keys: string[]): Promise<RawAnnotation[]> {
    const out: RawAnnotation[] = [];
    for (let i = 0; i < keys.length; i += 50) {
      const chunk = keys.slice(i, i + 50);
      const res = await this.sendWeb(
        `${this.libraryPath(groupId)}/items`,
        { itemKey: chunk.join(","), itemType: "annotation", include: "data", limit: String(chunk.length) },
        {},
        false,
      );
      out.push(...(res.json as ApiItem[]).filter((a) => a.data.itemType === "annotation"));
    }
    return out;
  }

  /** An annotation's parentItem is its file; that file's parentItem is the item it belongs to. */
  /** viaWeb sends the lookups to the web API whatever the target, as for annotations found there. */
  private clearWebAnnotations(): void {
    this.webAnnotations.clear();
    this.webParents.clear();
  }

  private async withParents(groupId: string | null, api: RawAnnotation[], viaWeb = false): Promise<AnnotationInfo[]> {
    const annotations = api.filter((a) => a.data.itemType === "annotation" && a.data.parentItem);
    const lib = groupId ?? "user";
    const parents = new Map<string, string | null>();
    if (viaWeb) {
      for (const a of annotations) {
        const known = this.webParents.get(`${lib}:${a.data.parentItem!}`);
        if (known !== undefined) parents.set(a.data.parentItem!, known);
      }
    }
    const files = [...new Set(annotations.map((a) => a.data.parentItem!))].filter((f) => !parents.has(f));
    for (let i = 0; i < files.length; i += 50) {
      const chunk = files.slice(i, i + 50);
      const params = {
        itemKey: chunk.join(","),
        // An attachment's key also brings back its annotations (the search includes children), which
        // would crowd the attachment out of the limit.
        itemType: "attachment",
        include: "data",
        limit: String(chunk.length),
      };
      const path = `${this.libraryPath(groupId)}/items`;
      const res = viaWeb ? ((await this.sendWeb(path, params, {}, false)).json as ApiItem[]) : await this.get(path, params);
      for (const f of res) {
        parents.set(f.key, f.data.parentItem ?? null);
        if (viaWeb) this.webParents.set(`${lib}:${f.key}`, f.data.parentItem ?? null);
      }
    }
    return toAnnotations(groupId, annotations, parents);
  }

  /** Whether a style is a note style, from its CSL file on zotero.org; null if unknown. Asked once per style. */
  private styleIsNote(style: string): Promise<boolean | null> {
    let answer = this.noteStyles.get(style);
    if (!answer) {
      const url = styleUrl(style);
      if (!url) return Promise.resolve(null);
      // Formatting waits on this, so it gets little time. A failed read is remembered until the next
      // reload or settings change: note styles read from the web then show as in-text citations.
      answer = withTimeout(requestUrl({ url, throw: false }), STYLE_TIMEOUT_MS)
        .then((res) => (res.status === 200 ? cslIsNote(res.text) : null))
        .catch(() => null);
      this.noteStyles.set(style, answer);
    }
    return answer;
  }

  /** Fetches items with CSL-JSON and a formatted entry, batched by library. */
  async fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>> {
    const out = new Map<string, ZoteroItem>();
    const byLibrary = new Map<string | null, string[]>();
    for (const ref of refs) {
      const keys = byLibrary.get(ref.groupId) ?? [];
      keys.push(ref.key);
      byLibrary.set(ref.groupId, keys);
    }
    for (const [groupId, keys] of byLibrary) {
      for (let i = 0; i < keys.length; i += 50) {
        const chunk = keys.slice(i, i + 50);
        const style = this.getStyle();
        const res = await this.request(
          `${this.libraryPath(groupId)}/items`,
          {
            itemKey: chunk.join(","),
            // The in-text citation comes along so switching citation display needs no refetch.
            include: "data,csljson,bib,citation",
            style,
            // The web API returns 25 items unless asked for more.
            limit: String(chunk.length),
          },
          {},
          true,
        );
        // The web API doesn't mark note-style citations as the app does, so ask the style itself.
        const note = this.webResponses.has(res) ? await this.styleIsNote(style) : null;
        const wanted = new Set(chunk);
        for (const api of res.json as ApiItem[]) {
          if (!wanted.has(api.key)) continue;
          const item = this.convert(api, groupId);
          if (!item) continue;
          if (note !== null && item.citation) item.citation = { ...item.citation, note };
          out.set(itemId(item.ref), item);
        }
      }
    }
    return out;
  }
}

/** The app's library versions mean nothing to the web API, so a request sent there asks unconditionally. */
function withoutVersion(headers: Record<string, string>): Record<string, string> {
  const { "If-Modified-Since-Version": _since, ...rest } = headers;
  return rest;
}

function byLibrary(refs: ItemRef[]): Map<string | null, string[]> {
  const out = new Map<string | null, string[]>();
  for (const ref of refs) {
    const keys = out.get(ref.groupId) ?? [];
    keys.push(ref.key);
    out.set(ref.groupId, keys);
  }
  return out;
}

function header(res: RequestUrlResponse, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(res.headers)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

/** Keeps the entry text and drops the style's own number, which assumes a one-item bibliography. */
function cleanBib(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(".csl-left-margin, .Z3988").forEach((el) => el.remove());
  const entry = doc.querySelector(".csl-right-inline") ?? doc.querySelector(".csl-entry");
  return (entry?.innerHTML ?? "").trim();
}

/** A one-item citation as plain text. Note styles wrap it in a list, which textContent drops. */
function cleanCitation(html: string): StyleCitation | undefined {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const text = (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  // For a note-class style, Zotero.Cite.makeFormattedBibliographyOrCitationList wraps citations
  // in <ol><li>, even a single one; other styles get the bare citation.
  return { text, superscript: doc.querySelector("sup") !== null, note: doc.querySelector("ol") !== null };
}

export function plainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The library part of an API path ("/users/0", "/groups/123"), or the personal library. */
function libraryOf(path: string): string {
  return /^\/(?:users|groups)\/\d+/.exec(path)?.[0] ?? "/users/0";
}
