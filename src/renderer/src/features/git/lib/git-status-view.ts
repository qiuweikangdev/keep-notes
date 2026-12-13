import type { GitStatus } from "@/types";

export type GitStatusKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "unmerged";

export interface GitStatusBadge {
  kind: GitStatusKind;
  label: "M" | "A" | "D" | "R" | "C" | "U";
  title: string;
  color: string;
}

export interface GitFileTreeNode {
  name: string;
  path: string;
  isFile: boolean;
  children: GitFileTreeNode[];
}

const STATUS_BADGES: Record<GitStatusKind, GitStatusBadge> = {
  modified: {
    kind: "modified",
    label: "M",
    title: "文件被修改",
    color: "#3794ff",
  },
  added: {
    kind: "added",
    label: "A",
    title: "新增文件",
    color: "#73c991",
  },
  deleted: {
    kind: "deleted",
    label: "D",
    title: "文件被删除",
    color: "#f85149",
  },
  renamed: {
    kind: "renamed",
    label: "R",
    title: "文件被重命名",
    color: "#c586c0",
  },
  copied: {
    kind: "copied",
    label: "C",
    title: "文件被复制",
    color: "#c586c0",
  },
  unmerged: {
    kind: "unmerged",
    label: "U",
    title: "文件有冲突，尚未合并",
    color: "#e2c08d",
  },
};

function normalizeGitPath(filePath: string): string {
  return filePath.includes("\\") ? filePath.replaceAll("\\", "/") : filePath;
}

function getBadgeFromRawStatus(statusText: string): GitStatusBadge | null {
  if (!statusText.trim()) return null;
  if (statusText.includes("U")) return STATUS_BADGES.unmerged;
  if (statusText.includes("D")) return STATUS_BADGES.deleted;
  if (statusText.includes("R")) return STATUS_BADGES.renamed;
  if (statusText.includes("C")) return STATUS_BADGES.copied;
  if (statusText.includes("A") || statusText.includes("?")) {
    return STATUS_BADGES.added;
  }
  if (statusText.includes("M")) return STATUS_BADGES.modified;

  return null;
}

export function buildGitStatusView(status: GitStatus | null) {
  const allFilePaths: string[] = [];
  const stagedFilePaths: string[] = [];
  const unstagedFilePaths: string[] = [];
  const fileBadgeMap = new Map<string, GitStatusBadge | null>();
  const rawStatusByPath = new Map<string, GitStatus["files"][number]>();
  const visible = new Map<string, string>();
  const staged = new Set<string>();
  const partial = new Set<string>();
  let modifiedCount = 0;
  let addedCount = 0;
  let deletedCount = 0;

  // 使用规范路径去重，但操作文件时保留 Git 首次返回的路径和顺序。
  const include = (path: string) => {
    const key = normalizeGitPath(path);
    if (key && !visible.has(key)) visible.set(key, path);
    return key;
  };

  if (status) {
    for (const path of status.staged) staged.add(include(path));
    for (const path of status.modified)
      fileBadgeMap.set(include(path), STATUS_BADGES.modified);
    for (const path of status.not_added)
      fileBadgeMap.set(include(path), STATUS_BADGES.added);
    for (const path of status.deleted) include(path);
    for (const path of status.created)
      fileBadgeMap.set(include(path), STATUS_BADGES.added);
    for (const file of status.renamed) {
      fileBadgeMap.set(normalizeGitPath(file.from), STATUS_BADGES.renamed);
      fileBadgeMap.set(include(file.to), STATUS_BADGES.renamed);
    }
    // 状态优先级与显示顺序不同：冲突、删除优先于重命名及新增。
    for (const path of status.deleted)
      fileBadgeMap.set(normalizeGitPath(path), STATUS_BADGES.deleted);
    for (const path of status.conflicted)
      fileBadgeMap.set(include(path), STATUS_BADGES.unmerged);
    for (const file of status.files) {
      const key = include(file.path);
      if (!rawStatusByPath.has(key)) rawStatusByPath.set(key, file);
      // 同一文件可能只有部分变更进入暂存区，此时两个分组都要保留它。
      if (
        ![" ", "?", "!"].includes(file.index) &&
        ![" ", "!"].includes(file.working_dir)
      )
        partial.add(key);
    }
  }

  for (const [key, path] of visible) {
    allFilePaths.push(path);
    const isStaged = staged.has(key);
    if (isStaged) stagedFilePaths.push(path);
    if (!isStaged || partial.has(key)) unstagedFilePaths.push(path);
    let badge = fileBadgeMap.get(key);
    if (!badge) {
      const raw = rawStatusByPath.get(key);
      badge = raw ? getBadgeFromRawStatus(raw.index + raw.working_dir) : null;
      fileBadgeMap.set(key, badge);
    }
    if (key !== path) fileBadgeMap.set(path, badge);
    if (badge?.kind === "modified") modifiedCount++;
    else if (badge?.kind === "added") addedCount++;
    else if (badge?.kind === "deleted") deletedCount++;
  }

  // 平铺列表不建树。展开、收起目录或编辑提交信息时复用当前快照的目录树。
  const trees: Partial<Record<"staged" | "unstaged", GitFileTreeNode[]>> = {};
  const getFileTree = (section: "staged" | "unstaged") =>
    (trees[section] ??= buildGitFileTree(
      section === "staged" ? stagedFilePaths : unstagedFilePaths,
    ));

  return {
    allFilePaths,
    stagedFilePaths,
    unstagedFilePaths,
    fileBadgeMap,
    rawStatusByPath,
    modifiedCount,
    addedCount,
    deletedCount,
    getFileTree,
  };
}

// 单文件查询也共享同一份 IPC 状态快照的索引，更新状态后旧快照可被回收。
const badgeIndexes = new WeakMap<
  GitStatus,
  Map<string, GitStatusBadge | null>
>();

export function getVisibleGitFilePaths(status: GitStatus): string[] {
  const view = buildGitStatusView(status);
  badgeIndexes.set(status, view.fileBadgeMap);
  return view.allFilePaths;
}

export function getGitStatusBadge(
  status: GitStatus,
  filePath: string,
): GitStatusBadge | null {
  let index = badgeIndexes.get(status);
  if (!index) {
    index = buildGitStatusView(status).fileBadgeMap;
    badgeIndexes.set(status, index);
  }
  return index.get(normalizeGitPath(filePath)) ?? null;
}

const collator = new Intl.Collator("zh-CN");

export function buildGitFileTree(filePaths: string[]): GitFileTreeNode[] {
  const root: GitFileTreeNode[] = [];
  const byPath = new Map<string, GitFileTreeNode>();

  // 按完整路径定位节点，避免同一目录的每个文件都从头查找兄弟节点。
  for (const filePath of filePaths) {
    const parts = normalizeGitPath(filePath).split("/");
    let current = root;
    let path = "";
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i];
      path = i === 0 ? name : path + "/" + name;
      let node = byPath.get(path);
      if (!node) {
        node = { name, path, isFile: i === parts.length - 1, children: [] };
        byPath.set(path, node);
        current.push(node);
      }
      current = node.children;
    }
  }

  // 文件夹优先并按名称稳定排序，让树形缩进和扫描顺序接近 VS Code。
  const sortNodes = (nodes: GitFileTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
      return collator.compare(a.name, b.name);
    });
    for (const node of nodes)
      if (node.children.length) sortNodes(node.children);
  };
  sortNodes(root);
  return root;
}
