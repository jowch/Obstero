import esbuild from "esbuild";
import builtins from "builtin-modules";
import { copyFileSync, mkdirSync, watch } from "node:fs";

// dist/ is a complete plugin folder: the bundle plus copies of these files.
// The originals stay at the repo root, where Obsidian's community listing reads manifest.json.
const outdir = "dist";
const staticFiles = ["manifest.json", "styles.css"];

function copyStatic(file) {
  mkdirSync(outdir, { recursive: true });
  copyFileSync(file, `${outdir}/${file}`);
}

const prod = process.argv[2] === "production";

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtins,
  ],
  format: "cjs",
  target: "es2020",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: `${outdir}/main.js`,
});

staticFiles.forEach(copyStatic);

if (prod) {
  await ctx.rebuild();
  process.exit(0);
} else {
  await ctx.watch();
  // Neither file is part of the bundle, so esbuild does not watch them.
  for (const file of staticFiles) {
    watch(file, () => {
      copyStatic(file);
      console.log(`copied ${file} to ${outdir}/`);
    });
  }
}
