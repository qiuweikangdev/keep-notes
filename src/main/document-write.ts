import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { join, parse, resolve } from "node:path";
import { mergeDocumentEdits } from "../shared/document-merge";
import type { DocumentWriteResult } from "../shared/types";

const writes = new Map<string, Promise<unknown>>();

// 同一文件的检查与替换必须串行，避免两个窗口同时读到同一个旧版本。
function enqueue<T>(path: string, run: () => Promise<T>): Promise<T> {
  const key = resolve(path);
  const previous = writes.get(key);
  const task = previous ? previous.then(run, run) : run();
  writes.set(key, task);
  const release = () => {
    if (writes.get(key) === task) writes.delete(key);
  };
  void task.then(release, release);
  return task;
}

/** 冲突副本与笔记放在一起，重启后仍能找回。排他创建，绝不复用同名文件。 */
export async function keepConflictCopy(path: string, content: string) {
  const { dir, name, ext } = parse(path);
  const date = new Date().toISOString().replace(/[:.]/g, "-");
  const title = Array.from(name).slice(0, 42).join("");
  for (let index = 0; ; index++) {
    const suffix = index ? `-${index}` : "";
    const copy = join(
      dir,
      `${title} (冲突副本 ${date}${suffix})${ext || ".md"}`,
    );
    try {
      await fs.writeFile(copy, content, { flag: "wx", mode: 0o600 });
      return copy;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

async function checkedWrite(
  path: string,
  content: string,
  base: string,
): Promise<DocumentWriteResult | void> {
  // 保留符号链接本身，替换目标文件。路径消失时禁止在原位置重新创建文档。
  const target = await fs.realpath(path);
  const { dir } = parse(target);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await fs.stat(target, { bigint: true });
    const disk = await fs.readFile(target, "utf8");
    if (disk === content) return;
    const merged = mergeDocumentEdits(base, content, disk);
    if (merged === null) {
      const conflictPath = await keepConflictCopy(path, content);
      return { content: disk, conflictPath };
    }
    if (merged !== disk) {
      await fs.access(target, constants.W_OK);
      const temporary = join(dir, `.keep-notes-${randomUUID()}.tmp`);
      const handle = await fs.open(temporary, "wx", 0o600);
      let replaced = false;
      try {
        try {
          await handle.writeFile(merged, "utf8");
          await handle.chmod(Number(before.mode & 0o777n));
          await handle.sync();
        } finally {
          await handle.close();
        }
        // 准备临时文件期间其他程序仍可能保存或改名，替换前再次确认文件身份。
        const latest = await fs.stat(target, { bigint: true });
        if (
          before.dev !== latest.dev ||
          before.ino !== latest.ino ||
          before.ctimeNs !== latest.ctimeNs ||
          before.size !== latest.size ||
          (await fs.realpath(path)) !== target
        )
          continue;
        if (before.nlink > 1n) {
          // 直接替换会悄悄断开硬链接。保存到现有文件描述符，路径消失时不会重建。
          const original = await fs.open(target, "r+");
          try {
            if ((await original.stat({ bigint: true })).ino !== before.ino)
              continue;
            await original.writeFile(merged);
            await original.truncate(Buffer.byteLength(merged));
            await original.sync();
          } finally {
            await original.close();
          }
        } else {
          await fs.rename(temporary, target);
          replaced = true;
        }
      } finally {
        if (!replaced) await fs.rm(temporary, { force: true });
      }
    }
    if (merged !== content) return { content: merged };
    return;
  }
  throw new Error("文件正在被其他程序修改，请稍后重试或另存为。");
}

export function writeDocument(
  path: string,
  content: string,
  base?: string,
): Promise<DocumentWriteResult | void> {
  return enqueue(path, async () => {
    // 新建文件或明确选择另存位置时没有旧版本。已打开的笔记必须携带读取时的底稿。
    if (base === undefined) return fs.writeFile(path, content, "utf8");
    try {
      return await checkedWrite(path, content, base);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new Error("原文件已被移动或删除，请另存为以保留修改。", {
          cause: error,
        });
      throw error;
    }
  });
}
