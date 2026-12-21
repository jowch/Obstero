import tseslint from "typescript-eslint";
import scan from "eslint-plugin-obsidianmd-scan";

// The community directory's scan flagged Node.js module loads that `npm run lint` accepts: its
// findings match obsidianmd/no-nodejs-modules as of eslint-plugin-obsidianmd 0.4.x, which sees a
// guard only in a Platform.isDesktop check (such as an early return as the function's first
// statement), not in a try. Run that version of the rule as well, and fail on any finding.
export default [
  {
    files: ["src/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    plugins: { scan },
    rules: { "scan/no-nodejs-modules": "error" },
  },
];
