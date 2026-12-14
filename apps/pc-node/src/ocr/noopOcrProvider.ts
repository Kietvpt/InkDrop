import type { IOcrProvider, OcrInput, OcrResult } from '@inkdrop/protocol';

export class NoopOcrProvider implements IOcrProvider {
  public readonly id = 'none';

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async extractMarkdown(input: OcrInput): Promise<OcrResult> {
    const start = Date.now();
    return {
      title: `InkDrop Note (${input.noteId.slice(0, 8)})`,
      markdownBody: '',
      detectedTasks: [],
      providerName: this.id,
      durationMs: Date.now() - start,
    };
  }
}
