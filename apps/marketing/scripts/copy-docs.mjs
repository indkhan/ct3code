import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// apps/docs builds the user docs with base `/docs`; stage them under dist/docs and
// rebase root-relative `/docs` paths so GitHub Pages subpath deploys (e.g. `/ct3code/docs`)
// resolve CSS, fonts, scripts, and internal doc links cleanly without 404s.
const marketingDir = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
const docsDist = NodePath.join(marketingDir, "..", "docs", "dist");
const target = NodePath.join(marketingDir, "dist", "docs");

if (!NodeFS.existsSync(NodePath.join(docsDist, "index.html"))) {
  throw new Error(`Expected a built docs site in ${docsDist}. Run the @t3tools/docs build first.`);
}

NodeFS.rmSync(target, { recursive: true, force: true });
NodeFS.cpSync(docsDist, target, { recursive: true });

const rawBase = process.env.ASTRO_BASE ?? "/ct3code";
const base = rawBase === "/" ? "" : `/${rawBase.replace(/^\/+|\/+$/g, "")}`;

if (base) {
  const siteUrl = `https://indkhan.github.io${base}`;
  const textExtensions = new Set([".html", ".css", ".js", ".mjs", ".json", ".xml", ".txt", ".md"]);

  const rewriteDir = (dir) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        rewriteDir(fullPath);
        continue;
      }
      if (!textExtensions.has(NodePath.extname(entry.name).toLowerCase())) continue;

      const original = NodeFS.readFileSync(fullPath, "utf8");
      const rewritten = original
        .replaceAll("https://t3.codes/docs", `${siteUrl}/docs`)
        .replaceAll("https://t3.codes/download", `${siteUrl}/download`)
        .replaceAll('"/docs/', `"${base}/docs/`)
        .replaceAll("'/docs/", `'${base}/docs/`)
        .replaceAll('"/docs"', `"${base}/docs"`)
        .replaceAll("'/docs'", `'${base}/docs'`)
        .replaceAll("(/docs/", `(${base}/docs/`);

      if (rewritten !== original) {
        NodeFS.writeFileSync(fullPath, rewritten, "utf8");
      }
    }
  };

  rewriteDir(target);
}
