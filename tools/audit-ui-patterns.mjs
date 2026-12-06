import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../apps/ui/src/", import.meta.url);
const files = readdirSync(root, { recursive: true })
  .filter((file) => file.endsWith(".tsx"))
  .sort();
const count = (source, expression) => [...source.matchAll(expression)].length;

console.log("# FTOPS UI source inventory\n");
console.log("Generated with `node tools/audit-ui-patterns.mjs`.\n");
console.log(
  "Textual candidates only: native elements are not automatically defects (for example file inputs). Shared imports do not establish compliance. This inventory does not verify rendering, permissions, accessibility or behavior. See [the audit](ftops-ui-design-system-audit.md) for route coverage and follow-up work.\n",
);
console.log("## Registered routes\n");
console.log(
  "| Declared path segment (relative to parent) | Route module |\n| --- | --- |",
);
const routes = readFileSync(new URL("routes.ts", root), "utf8");
console.log("| Index | routes/index.tsx |");
for (const [, path, module] of routes.matchAll(
  /route\("([^"]*)",\s*"([^"]*)"/g,
)) {
  console.log(`| ${path || "(root)"} | ${module} |`);
}
console.log("\n## All TSX modules\n");
console.log(
  "| Module | Shared UI import | Native buttons | Native fields | Native tables | Native dialogs / dialog roles | Local token import |",
);
console.log("| --- | --- | ---: | ---: | ---: | ---: | --- |");
for (const file of files) {
  const source = readFileSync(new URL(file, root), "utf8");
  const cells = [
    file,
    /from\s+"@from-trees\/ui(?:\/[^\"]*)?"/.test(source) ? "Yes" : "—",
    count(source, /<button\b/g),
    count(source, /<(?:input|select|textarea)\b/g),
    count(source, /<table\b/g),
    count(source, /<dialog\b|role="dialog"/g),
    /from\s+"[^\"]*theme\/tokens\.stylex"/.test(source) ? "Yes" : "—",
  ];
  console.log(`| ${cells.join(" | ")} |`);
}
console.log(`\nScanned ${files.length} TSX modules in \`apps/ui/src\`.`);
