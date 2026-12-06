// Dependency-limited source checks. This does not replace the UI's verify/build scripts.
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ui = join(root, "apps/ui");
const require = createRequire(join(ui, "package.json"));
// An optional absolute module path permits using an already installed esbuild offline.
const esbuild = require(process.argv[2] || "esbuild");
const sharedSource =
  process.argv[3] ||
  dirname(fileURLToPath(import.meta.resolve("@from-trees/ui")));
{
  const files = readdirSync(join(ui, "src"), { recursive: true }).filter(
    (file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"),
  );
  for (const file of files) {
    await esbuild.transform(readFileSync(join(ui, "src", file), "utf8"), {
      loader: file.endsWith(".tsx") ? "tsx" : "ts",
      sourcefile: file,
    });
  }
  console.log(`PASS: parsed ${files.length} UI TypeScript modules`);
  const entries = files
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => `src/${file}`);
  const result = await esbuild.build({
    absWorkingDir: ui,
    entryPoints: entries,
    outdir: join(ui, ".source-check-output"),
    bundle: true,
    format: "esm",
    write: false,
    packages: "external",
    tsconfig: "tsconfig.json",
    metafile: true,
    plugins: [
      {
        name: "vendored-shared-ui",
        setup(build) {
          build.onResolve(
            { filter: /^@from-trees\/ui(?:\/(?:tokens\.stylex|utilities))?$/ },
            ({ path }) => ({
              path: join(
                sharedSource,
                path.endsWith("tokens.stylex")
                  ? "tokens.stylex.ts"
                  : path.endsWith("utilities")
                    ? "utilities.ts"
                    : "index.ts",
              ),
            }),
          );
        },
      },
    ],
  });
  console.log(
    `PASS: static export resolution for ${entries.length} TSX entries (${Object.keys(result.metafile.inputs).length} input modules)`,
  );
  console.log(
    "LIMIT: runtime dependencies are external; no type checking, StyleX compilation, rendering, behavior or accessibility verification.",
  );
}
