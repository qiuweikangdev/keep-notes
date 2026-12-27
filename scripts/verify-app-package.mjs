import { statSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { join } from "node:path";

// 沿用 electron-builder 自带的归档读取器，兼容 pnpm 未提升间接依赖的布局。
const require = createRequire(import.meta.url);
const builder = createRequire(require.resolve("electron-builder"));
const { listPackage, extractFile, statFile } = createRequire(
  builder.resolve("app-builder-lib"),
)("@electron/asar");

export default function afterPack({ appOutDir, packager }) {
  const archive = join(packager.getResourcesDir(appOutDir), "app.asar");
  const entries = new Set(
    listPackage(archive).map((entry) =>
      entry.replaceAll("\\", "/").replace(/^\/+/, ""),
    ),
  );
  const ensure = (name) => {
    if (!entries.has(name)) throw new Error(`安装包缺少 ${name}`);
  };
  const read = (name) => {
    ensure(name);
    return extractFile(archive, name).toString("utf8");
  };

  for (const name of [
    "LICENSE",
    "resources/icon.png",
    "out/renderer/third-party-licenses.md",
  ]) {
    ensure(name);
  }
  for (const entry of entries) {
    if (
      /^(?:src|docs|\.agents|\.superpowers|node_modules\/(?:react-icons|lucide-react|@emoji-mart\/data))\//.test(
        entry,
      ) ||
      entry.endsWith(".map")
    ) {
      throw new Error(`安装包包含重复资源或开发文件 ${entry}`);
    }
  }

  // 以本次构建的静态外部导入为准，避免误裁主进程与预加载运行时依赖。
  for (const entry of ["out/main/index.js", "out/preload/index.mjs"]) {
    const imports = read(entry).matchAll(
      /^\s*import\s+(?:[^;"']*?\s+from\s+)?["']([^"']+)["']/gm,
    );
    for (const [, id] of imports) {
      if (isBuiltin(id) || /^(?:electron(?:\/|$)|\.)/.test(id)) continue;
      const name = id
        .split("/")
        .slice(0, id.startsWith("@") ? 2 : 1)
        .join("/");
      ensure(`node_modules/${name}/package.json`);
    }
  }

  // 记录 HTML 实际引用的脚本和 modulepreload，避免将拆出的共享模块漏算。
  const sizes = { asar: statSync(archive).size };
  for (const entry of ["index", "quick-editor"]) {
    const html = read(`out/renderer/${entry}.html`);
    const scripts = new Set();
    for (const [, path] of html.matchAll(
      /(?:src|href)="\.\/(assets\/[^"]+\.(?:js|css))"/g,
    )) {
      const file = `out/renderer/${path}`;
      ensure(file);
      if (path.endsWith(".js")) scripts.add(file);
    }
    if (!scripts.size) throw new Error(`${entry} 入口缺少脚本`);
    sizes[entry] = [...scripts].reduce(
      (sum, file) => sum + statFile(archive, file).size,
      0,
    );
  }
  console.log("应用归档与窗口初始 JS 字节数", sizes);
}
