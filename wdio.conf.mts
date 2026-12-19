import * as path from "node:path";
import { fakeZotero } from "./test/e2e/fake-zotero.ts";

/**
 * End-to-end tests: a real Obsidian, run by wdio-obsidian-service, with Zite loaded from dist/
 * (run `npm run build` first) and a fake Zotero answering on Zotero's port.
 */
export const config: WebdriverIO.Config = {
  runner: "local",
  framework: "mocha",
  specs: ["./test/e2e/specs/**/*.e2e.ts"],
  // One Obsidian at a time: every worker's fake Zotero needs Zotero's port.
  maxInstances: 1,
  // The plugin's minAppVersion on the oldest installer (Electron) that runs it, and the newest of both.
  capabilities: [
    ["earliest", "earliest"],
    ["latest", "latest"],
  ].map(([appVersion, installerVersion]) => ({
    browserName: "obsidian",
    "wdio:obsidianOptions": {
      appVersion,
      installerVersion,
      plugins: ["./dist"],
      vault: "test/e2e/vault",
    },
  })),
  services: ["obsidian"],
  reporters: ["obsidian"],
  cacheDir: path.resolve(".obsidian-cache"),
  mochaOpts: { ui: "bdd", timeout: 60000 },
  logLevel: "warn",
  // Up before Obsidian starts, since Zite asks Zotero for the library as soon as the layout is ready.
  beforeSession: async () => {
    await fakeZotero().start();
  },
  afterSession: async () => {
    await fakeZotero().stop();
  },
};
