export class EditorChangeGate {
  private userRevision = 0;
  private documentRevision = 0;
  private serializedRevision = 0;

  markUserIntent(): void {
    this.userRevision += 1;
  }

  markDocumentChanged(): void {
    // 只有真正改动正文的事务才需要关闭保护，单纯移动光标不算编辑。
    this.documentRevision = this.userRevision;
  }

  hasPendingDocumentChange(): boolean {
    return this.documentRevision > this.serializedRevision;
  }

  resetAfterProgrammaticChange(): void {
    this.serializedRevision = this.userRevision;
  }

  capturePendingRevision(): number | null {
    return this.userRevision > this.serializedRevision
      ? this.userRevision
      : null;
  }

  markSerialized(revision: number): void {
    this.serializedRevision = Math.max(this.serializedRevision, revision);
  }
}
