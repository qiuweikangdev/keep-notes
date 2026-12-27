import type { ReactNode } from "react";
import {
  CodeXml,
  FileText,
  FolderSearch,
  GitCompare,
  ListTree,
  MoreHorizontal,
  PictureInPicture2,
  Plus,
  Save,
  Undo2,
  X,
} from "lucide-react";
import { DropdownMenu } from "@/components/ui/dropdown-menu";

const itemClassName =
  "quick-editor-actions-menu__item flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--selection-row-hover)]";

interface QuickEditorActionsMenuProps {
  isLoading?: boolean;
  isOutlineOpen: boolean;
  isOutlineDisabled: boolean;
  isSourceMode: boolean;
  onCompare?: () => void;
  onDiscard?: () => void;
  onRevealInFileManager?: () => void;
  onSave?: () => void;
  onToggleEditorMode: () => void;
  onToggleOutline: () => void;
  onNewWindow: () => void;
  onReturnToApplication: () => void;
  onCloseWindow: () => void;
  revealInFileManagerLabel?: string;
}

function ActionItem(props: {
  children: ReactNode;
  disabled?: boolean;
  icon: ReactNode;
  onSelect: () => void;
}) {
  return (
    <DropdownMenu.Item
      className={itemClassName}
      disabled={props.disabled}
      onSelect={props.onSelect}
    >
      {props.icon}
      <span>{props.children}</span>
    </DropdownMenu.Item>
  );
}

export function QuickEditorActionsMenu(props: QuickEditorActionsMenuProps) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="更多操作"
          className="quick-editor-window__action quick-editor-window__action--menu"
        >
          <MoreHorizontal aria-hidden="true" size={16} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="quick-editor-actions-menu"
        >
          <ActionItem
            disabled={props.isOutlineDisabled || props.isLoading}
            icon={<ListTree aria-hidden="true" size={14} />}
            onSelect={props.onToggleOutline}
          >
            {props.isOutlineOpen ? "隐藏大纲" : "显示大纲"}
          </ActionItem>
          <ActionItem
            icon={
              props.isSourceMode ? (
                <FileText aria-hidden="true" size={14} />
              ) : (
                <CodeXml aria-hidden="true" size={14} />
              )
            }
            disabled={props.isLoading}
            onSelect={props.onToggleEditorMode}
          >
            {props.isSourceMode ? "切换到富文本模式" : "切换到源码模式"}
          </ActionItem>
          {props.onSave ? (
            <ActionItem
              icon={<Save aria-hidden="true" size={14} />}
              disabled={props.isLoading}
              onSelect={props.onSave}
            >
              保存
            </ActionItem>
          ) : null}
          <DropdownMenu.Separator className="quick-editor-actions-menu__separator" />
          <ActionItem
            icon={<Plus aria-hidden="true" size={14} />}
            onSelect={props.onNewWindow}
          >
            新建浮动窗口
          </ActionItem>
          <ActionItem
            icon={<PictureInPicture2 aria-hidden="true" size={14} />}
            disabled={props.isLoading}
            onSelect={props.onReturnToApplication}
          >
            返回主窗口
          </ActionItem>
          {props.onRevealInFileManager && props.revealInFileManagerLabel ? (
            <ActionItem
              icon={<FolderSearch aria-hidden="true" size={14} />}
              onSelect={props.onRevealInFileManager}
            >
              {props.revealInFileManagerLabel}
            </ActionItem>
          ) : null}
          {props.onCompare && props.onDiscard ? (
            <>
              <DropdownMenu.Separator className="quick-editor-actions-menu__separator" />
              <ActionItem
                icon={<GitCompare aria-hidden="true" size={14} />}
                disabled={props.isLoading}
                onSelect={props.onCompare}
              >
                比较差异
              </ActionItem>
              <ActionItem
                icon={<Undo2 aria-hidden="true" size={14} />}
                disabled={props.isLoading}
                onSelect={props.onDiscard}
              >
                放弃更改
              </ActionItem>
            </>
          ) : null}
          <DropdownMenu.Separator className="quick-editor-actions-menu__separator" />
          <ActionItem
            icon={<X aria-hidden="true" size={14} />}
            onSelect={props.onCloseWindow}
          >
            关闭浮动窗口
          </ActionItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
