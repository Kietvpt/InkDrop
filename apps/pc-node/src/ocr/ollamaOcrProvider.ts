import fs from 'node:fs';
import type { IOcrProvider, OcrInput, OcrResult } from '@inkdrop/protocol';
import { buildHandwritingOcrPrompt, parseOcrMarkdown } from './markdownParser.js';

export interface OllamaOcrProviderOptions {
  baseUrl?: string;
  model?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface OllamaChatResponse {
  message?: {
    content?: string;
  };
  response?: string;
}

export class OllamaOcrProvider implements IOcrProvider {
  readonly id = 'ollama-local';
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: OllamaOcrProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.model = (options.model ?? 'qwen2.5vl:3b').trim() || 'qwen2.5vl:3b';
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 4_000;
  }

  async isAvailable(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async extractMarkdown(input: OcrInput): Promise<OcrResult> {
    if (!input.imagePaths || input.imagePaths.length === 0) {
      throw new Error('At least one image path is required for Ollama OCR');
    }

    const startMs = Date.now();
    const imagesBase64 = input.imagePaths.map((p) =>
      fs.readFileSync(p).toString('base64'),
    );

    const prompt = buildHandwritingOcrPrompt({
      ...(input.languageHint ? { languageHint: input.languageHint } : {}),
      ...(input.projectContextHint
        ? { projectContextHint: input.projectContextHint }
        : {}),
    });

    const response = await this.fetchFn(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        messages: [
          {
            role: 'user',
            content: prompt,
            images: imagesBase64,
          },
        ],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(
        `Ollama OCR request failed (HTTP ${response.status}): ${errBody.slice(0, 200)}`,
      );
    }

    const json = (await response.json()) as OllamaChatResponse;
    const rawText = (json.message?.content ?? json.response ?? '').trim();
    if (!rawText) {
      throw new Error('Ollama OCR returned empty content');
    }

    const parsed = parseOcrMarkdown(rawText);
    return {
      title: parsed.title,
      markdownBody: parsed.markdownBody,
      detectedTasks: parsed.detectedTasks,
      providerName: `ollama:${this.model}`,
      durationMs: Math.max(1, Date.now() - startMs),
    };
  }
}
