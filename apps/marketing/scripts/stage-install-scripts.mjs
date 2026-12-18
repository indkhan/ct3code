import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const marketingDir = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
const repoRoot = NodePath.dirname(NodePath.dirname(marketingDir));
const publicDir = NodePath.join(marketingDir, "public");
NodeFS.mkdirSync(publicDir, { recursive: true });

const rawBase = process.env.ASTRO_BASE ?? "/ct3code";
const base = rawBase === "/" ? "" : `/${rawBase.replace(/^\/+|\/+$/g, "")}`;
const siteUrl = `https://indkhan.github.io${base}`;

for (const name of ["install.sh", "install.ps1"]) {
  const source = NodeFS.readFileSync(NodePath.join(repoRoot, "scripts", name), "utf8");
  const rewritten = source
    .replaceAll('repo="pingdotgg/t3code"', 'repo="indkhan/ct3code"')
    .replaceAll('$repo = "pingdotgg/t3code"', '$repo = "indkhan/ct3code"')
    .replaceAll("https://t3.codes/install.sh", `${siteUrl}/install.sh`)
    .replaceAll("https://t3.codes/install.ps1", `${siteUrl}/install.ps1`);
  NodeFS.writeFileSync(NodePath.join(publicDir, name), rewritten, "utf8");
}
