import fs from 'node:fs';
import {
  detectImageMagicBytes,
  type IOcrProvider,
  type OcrInput,
  type OcrResult,
} from '@inkdrop/protocol';
import { buildHandwritingOcrPrompt, parseOcrMarkdown } from './markdownParser.js';

export interface GeminiOcrProviderOptions {
  apiKey: string;
  model?: string;
  endpointBase?: string;
  fetchFn?: typeof fetch;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

export class GeminiOcrProvider implements IOcrProvider {
  readonly id = 'gemini';
  private readonly apiKey: string;
  private readonly model: string;
  private readonly endpointBase: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: GeminiOcrProviderOptions) {
    this.apiKey = options.apiKey.trim();
    this.model = (options.model ?? 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
    this.endpointBase = (
      options.endpointBase ?? 'https://generativelanguage.googleapis.com/v1beta'
    ).replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  async isAvailable(): Promise<boolean> {
    return this.apiKey.length > 0;
  }

  async extractMarkdown(input: OcrInput): Promise<OcrResult> {
    if (!this.apiKey) {
      throw new Error('Gemini API key is not configured on PC Node');
    }
    if (!input.imagePaths || input.imagePaths.length === 0) {
      throw new Error('At least one image path is required for OCR');
    }

    const startMs = Date.now();
    const parts: Array<
      { text: string } | { inline_data: { mime_type: string; data: string } }
    > = [
      {
        text: buildHandwritingOcrPrompt({
          ...(input.languageHint ? { languageHint: input.languageHint } : {}),
          ...(input.projectContextHint
            ? { projectContextHint: input.projectContextHint }
            : {}),
        }),
      },
    ];

    for (const imgPath of input.imagePaths) {
      const bytes = fs.readFileSync(imgPath);
      const detected = detectImageMagicBytes(bytes);
      const mimeType = detected?.mimeType ?? 'image/jpeg';
      parts.push({
        inline_data: {
          mime_type: mimeType,
          data: bytes.toString('base64'),
        },
      });
    }

    const url = `${this.endpointBase}/models/${encodeURIComponent(this.model)}:generateContent`;
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Red Line #4: Pass key strictly in header (never in URL query string)
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(
        `Gemini OCR request failed (HTTP ${response.status}): ${errBody.slice(0, 200)}`,
      );
    }

    const json = (await response.json()) as GeminiGenerateContentResponse;
    const rawText =
      json.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('\n')
        .trim() ?? '';

    if (!rawText) {
      throw new Error('Gemini OCR returned empty text');
    }

    const parsed = parseOcrMarkdown(rawText);
    return {
      title: parsed.title,
      markdownBody: parsed.markdownBody,
      detectedTasks: parsed.detectedTasks,
      providerName: this.model,
      durationMs: Math.max(1, Date.now() - startMs),
    };
  }
}
