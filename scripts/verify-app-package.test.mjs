// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import verifyPackage from "./verify-app-package.mjs";

const require = createRequire(import.meta.url);
const builder = createRequire(require.resolve("electron-builder"));
const { createPackage } = createRequire(builder.resolve("app-builder-lib"))(
  "@electron/asar",
);
const roots = [];

async function fixture(changes = {}) {
  const dir = await mkdtemp(join(tmpdir(), "keep-notes-package-"));
  roots.push(dir);
  const files = {
    LICENSE: "license",
    "resources/icon.png": "icon",
    "out/main/index.js":
      'import { app } from "electron";\nimport { is } from "@electron-toolkit/utils";',
    "out/preload/index.mjs": 'import "node:path";',
    "node_modules/@electron-toolkit/utils/package.json": "{}",
    "out/renderer/third-party-licenses.md": "licenses",
    "out/renderer/index.html":
      '<script src="./assets/main.js"></script><link rel="modulepreload" href="./assets/shared.js">',
    "out/renderer/quick-editor.html":
      '<script src="./assets/quick.js"></script><link rel="modulepreload" href="./assets/shared.js">',
    "out/renderer/assets/main.js": "main",
    "out/renderer/assets/quick.js": "quick",
    "out/renderer/assets/shared.js": "shared",
    ...changes,
  };
  for (const [name, content] of Object.entries(files)) {
    if (content === null) continue;
    const file = join(dir, "app", name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  await createPackage(join(dir, "app"), join(dir, "app.asar"));
  return { appOutDir: dir, packager: { getResourcesDir: (value) => value } };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0))
    await rm(dir, { recursive: true, force: true });
});

it("includes shared preload scripts in both window totals", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  verifyPackage(await fixture());
  expect(log).toHaveBeenCalledWith(expect.any(String), {
    asar: expect.any(Number),
    index: 10,
    "quick-editor": 11,
  });
});

it.each([
  ["node_modules/@electron-toolkit/utils/package.json", null],
  ["out/renderer/assets/shared.js", null],
  ["out/renderer/quick-editor.html", null],
  ["out/renderer/third-party-licenses.md", null],
  ["node_modules/react-icons/index.js", "duplicate"],
  ["out/main/index.js.map", "map"],
  ["docs/draft.md", "draft"],
])("rejects an invalid package at %s", async (file, content) => {
  const context = await fixture({ [file]: content });
  expect(() => verifyPackage(context)).toThrow(file);
});
