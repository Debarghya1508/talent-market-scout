import { build } from "esbuild-wasm";
import { copyFile } from "node:fs/promises";

await build({
  entryPoints: ["app.mjs"],
  outfile: "dist/app.js",
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  legalComments: "none",
});

await Promise.all(["index.html", "styles.css"].map(file => copyFile(file, "dist/" + file)));
