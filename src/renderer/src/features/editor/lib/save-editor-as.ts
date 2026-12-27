import { showAppToast } from "@/lib/app-toast";
import { CodeResult } from "@shared/types";

// 系统取消没有错误信息，真正的写入失败保留原稿并告知重试方式。
export async function saveEditorAs(content: string, title?: string | null) {
  try {
    const result = title
      ? await window.electronAPI.saveAs(content, title)
      : await window.electronAPI.saveAs(content);
    if (result.code === CodeResult.Success && result.data)
      return result.data.filePath;
    if (result.message) showAppToast(result.message);
  } catch {
    showAppToast("文件保存失败，内容已保留。请检查保存位置和写入权限后重试。");
  }
  return null;
}
