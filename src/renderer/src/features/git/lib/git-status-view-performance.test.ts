import { expect, it } from "vitest";
import type { GitStatus } from "@/types";
import { buildGitStatusView } from "./git-status-view";

it.each([100, 1_000, 3_000, 10_000])(
  "derives and indexes %i changed files without repeated row scans",
  (size) => {
    // 同级文件多，且每八个文件包含一个部分暂存项，覆盖平铺和树视图的共同热点。
    const modified = Array.from(
      { length: size },
      (_, i) => `docs/note-${i}.md`,
    );
    const status: GitStatus = {
      current: "main",
      tracking: "",
      ahead: 0,
      behind: 0,
      modified,
      staged: modified.filter((_, i) => i % 4 === 0),
      files: modified.map((path, i) => ({
        path,
        index: i % 4 === 0 ? "M" : " ",
        working_dir: i % 8 === 4 ? " " : "M",
      })),
      not_added: [],
      created: [],
      deleted: [],
      renamed: [],
      conflicted: [],
    };
    const report = process.env.GIT_PERF_REPORT === "1";
    const samples: number[][] = [[], [], [], []];
    for (let sample = report ? -1 : 0; sample < (report ? 5 : 1); sample++) {
      const start = performance.now();
      const view = buildGitStatusView(status);
      const derived = performance.now();
      let rows = 0;
      for (const group of [view.stagedFilePaths, view.unstagedFilePaths]) {
        for (const path of group) {
          if (view.rawStatusByPath.get(path.replaceAll("\\", "/"))) rows++;
        }
      }
      const indexed = performance.now();
      const staged = view.getFileTree("staged");
      const unstaged = view.getFileTree("unstaged");
      const finished = performance.now();
      expect(view.modifiedCount).toBe(size);
      expect(rows).toBe(size + Math.ceil(size / 8));
      expect(staged[0].children.length + unstaged[0].children.length).toBe(
        rows,
      );
      expect(view.getFileTree("unstaged")).toBe(unstaged);
      if (sample >= 0) {
        samples[0].push(derived - start);
        samples[1].push(indexed - derived);
        samples[2].push(finished - indexed);
        samples[3].push(finished - start);
      }
    }
    if (report) {
      // 首次运行只预热。CI 不以绝对耗时为阈值，避免并行测试调度造成误报。
      const [deriveMs, lookupMs, treeMs, totalMs] = samples.map((values) =>
        Number(values.toSorted((a, b) => a - b)[2].toFixed(3)),
      );
      console.info(
        "[git-status-benchmark]",
        JSON.stringify({ size, deriveMs, lookupMs, treeMs, totalMs }),
      );
    }
  },
);
