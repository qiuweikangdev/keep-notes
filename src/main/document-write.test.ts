import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeDocument, keepConflictCopy } from "./document-write";

describe("checked document writes", () => {
  let directory: string;
  let path: string;
  const original = "# 标题\r\n\r\n| A | 1 |\r\n";
  beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), "keep-notes-io-"));
    path = join(directory, "note.md");
    await fs.writeFile(path, original, { mode: 0o600 });
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it("merges a concurrent heading and table edit, keeping permissions and line endings", async () => {
    const a = original.replace("标题", "修改后的标题");
    const b = original.replace("1", "13");
    const both = a.replace("1", "13");
    const mode = (await fs.stat(path)).mode;
    const [, result] = await Promise.all([
      writeDocument(path, a, original),
      writeDocument(path, b, original),
    ]);
    expect(result).toEqual({ content: both });
    expect(await fs.readFile(path, "utf8")).toBe(both);
    expect((await fs.stat(path)).mode).toBe(mode);
    expect(await fs.readdir(directory)).toEqual(["note.md"]);
  });

  it("does not change the original inode for a clean or obsolete save", async () => {
    const external = original.replace("1", "13");
    await fs.writeFile(path, external);
    const before = await fs.stat(path);
    expect(await writeDocument(path, original, original)).toEqual({
      content: external,
    });
    await writeDocument(path, external, original);
    const after = await fs.stat(path);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  });

  it.each(["", "12", "中文🙂"])(
    "keeps both files when an edit to '%s' conflicts",
    async (value) => {
      const external = original.replace("1", "13");
      const local = original.replace("1", value);
      await fs.writeFile(path, external);
      const result = await writeDocument(path, local, original);
      expect(result?.content).toBe(external);
      expect(result?.conflictPath).toContain("冲突副本");
      expect(await fs.readFile(result!.conflictPath!, "utf8")).toBe(local);
      expect(await fs.readFile(path, "utf8")).toBe(external);
    },
  );

  it("never overwrites another recovery file even when the names collide", async () => {
    const copies = await Promise.all(
      ["A", "B", ""].map((text) => keepConflictCopy(path, text)),
    );
    expect(new Set(copies).size).toBe(3);
    expect(
      await Promise.all(copies.map((p) => fs.readFile(p, "utf8"))),
    ).toEqual(["A", "B", ""]);
  });

  it("does not recreate a moved file and releases the queue on failure", async () => {
    const other = join(directory, "moved.md");
    await fs.rename(path, other);
    await expect(writeDocument(path, "mine", original)).rejects.toThrow(
      "另存为",
    );
    expect(await fs.readdir(directory)).toEqual(["moved.md"]);
    await fs.rename(other, path);
    await writeDocument(path, "", original);
    expect(await fs.readFile(path, "utf8")).toBe("");
  });

  it.skipIf(process.platform === "win32")(
    "preserves symlink and hard link identities",
    async () => {
      const alias = join(directory, "alias.md");
      await fs.symlink(path, alias);
      await writeDocument(alias, "updated", original);
      expect((await fs.lstat(alias)).isSymbolicLink()).toBe(true);
      const hard = join(directory, "hard.md");
      await fs.link(path, hard);
      await writeDocument(path, "短", "updated");
      expect(await fs.readFile(hard, "utf8")).toBe("短");
    },
  );
});
