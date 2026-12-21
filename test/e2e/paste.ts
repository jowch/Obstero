/**
 * Pastes the system clipboard into a page in a real browser and returns what the page receives.
 *
 * The page stands in for a Google Doc: Playwright serves it at docs.google.com's address,
 * without loading anything from Google, because Safari hands a page's custom clipboard types only to the origin that
 * wrote them. Browsers run with a window: headless ones keep a clipboard of their own.
 */
import { type BrowserType, chromium, firefox, webkit } from "playwright";

export const BROWSERS = { chromium, firefox, webkit } satisfies Record<string, BrowserType>;

const PAGE = `<!doctype html><meta charset="utf-8"><div contenteditable style="height: 200px">Paste here</div>
<script>
  document.addEventListener("paste", (e) => {
    window.pasted = Object.fromEntries([...e.clipboardData.types].map((t) => [t, e.clipboardData.getData(t)]));
  });
</script>`;

/** Every type the page can read on paste, with its text. */
export async function pasteInto(name: keyof typeof BROWSERS): Promise<Record<string, string>> {
  const browser = await BROWSERS[name].launch({ headless: false });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
    await page.goto("https://docs.google.com/document/zite-test");
    await page.click("[contenteditable]");
    await page.keyboard.press("ControlOrMeta+V");
    const pasted = await page.waitForFunction(() => (window as { pasted?: Record<string, string> }).pasted, null, { timeout: 10000 });
    return (await pasted.jsonValue())!;
  } finally {
    await browser.close();
  }
}
