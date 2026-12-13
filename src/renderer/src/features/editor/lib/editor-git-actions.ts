export function toGitRelativePath(
  repositoryRoot: string,
  filePath: string,
): string {
  const normalizedRoot = normalizePath(repositoryRoot).replace(/\/+$/, "");
  const normalizedFile = normalizePath(filePath);
  const rootPrefix = `${normalizedRoot}/`;

  if (
    normalizedFile
      .toLocaleLowerCase()
      .startsWith(rootPrefix.toLocaleLowerCase())
  ) {
    return normalizedFile.slice(rootPrefix.length);
  }

  return normalizedFile.replace(/^\/+/, "");
}

export function hasNoHeadVersion(
  status: { created: string[]; not_added: string[] },
  filePath: string,
): boolean {
  const normalizedPath = normalizePath(filePath).toLocaleLowerCase();
  return [...status.created, ...status.not_added].some(
    (candidate) =>
      normalizePath(candidate).toLocaleLowerCase() === normalizedPath,
  );
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}

export function gitDocumentKey(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return /^(?:[a-z]:|\/\/)/i.test(normalized)
    ? normalized.toLowerCase()
    : normalized;
}

// 文件系统已过滤大部分元数据事件，仍须避免 status 改写 .git/index 后触发持续刷新。
export function isGitWorkspaceFile(root: string, path: string): boolean {
  const prefix = gitDocumentKey(root).replace(/\/+$/, "") + "/";
  const key = gitDocumentKey(path);
  return (
    key.startsWith(prefix) &&
    !key.slice(prefix.length).split("/").includes(".git")
  );
}
