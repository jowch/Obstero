/**
 * Pastes the system clipboard into a page in a real browser and returns what the page receives.
 *
 * The page stands in for a Google Doc: Playwright serves it at docs.google.com's address,
 * without loading anything from Google, because Safari hands a page's custom clipboard types only to the origin that
 * wrote them. Browsers run with a window: headless ones keep a clipboard of their own.
 */
import { build } from "esbuild";
import { type Browser, type BrowserType, chromium, firefox, webkit } from "playwright";

export const BROWSERS = { chromium, firefox, webkit } satisfies Record<string, BrowserType>;

const PAGE = `<!doctype html><meta charset="utf-8"><div contenteditable style="height: 200px">Paste here</div>
<script>
  document.addEventListener("paste", (e) => {
    window.pasted = Object.fromEntries([...e.clipboardData.types].map((t) => [t, e.clipboardData.getData(t)]));
  });
</script>`;

async function paste(browser: Browser): Promise<Record<string, string>> {
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  await page.goto("https://docs.google.com/document/zite-test");
  await page.click("[contenteditable]");
  await page.keyboard.press("ControlOrMeta+V");
  const pasted = await page.waitForFunction(() => (window as { pasted?: Record<string, string> }).pasted, null, { timeout: 10000 });
  return (await pasted.jsonValue())!;
}

/** Every type the page can read on paste, with its text. */
export async function pasteInto(name: keyof typeof BROWSERS): Promise<Record<string, string>> {
  const browser = await BROWSERS[name].launch({ headless: false });
  try {
    return await paste(browser);
  } finally {
    await browser.close();
  }
}

/** Runs Zite's copyTypes from a click in a real browser's page, then returns what a paste there gives. */
export async function copyTypesIn(name: keyof typeof BROWSERS, data: Record<string, string>): Promise<Record<string, string>> {
  const { outputFiles } = await build({ entryPoints: ["src/clipboard.ts"], bundle: true, write: false, format: "iife", globalName: "clip" });
  const browser = await BROWSERS[name].launch({ headless: false });
  try {
    const page = await browser.newPage();
    await page.setContent("<button>Copy</button>");
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.evaluate((data) => {
      document.querySelector("button")!.addEventListener("click", () => (window as any).clip.copyTypes(data, document));
    }, data);
    const failed: Error[] = [];
    page.on("pageerror", (e) => failed.push(e));
    await page.click("button");
    if (failed.length) throw failed[0];
    // Before the browser closes: on Linux its copy goes with it.
    return await paste(browser);
  } finally {
    await browser.close();
  }
}
