import type { IOcrProvider, OcrMode } from '@inkdrop/protocol';
import type { PcNodeStore } from '../config/store.js';
import { NoopOcrProvider } from './noopOcrProvider.js';
import { GeminiOcrProvider } from './geminiOcrProvider.js';
import { OllamaOcrProvider } from './ollamaOcrProvider.js';

export interface OcrRouterOptions {
  geminiFetchFn?: typeof fetch;
  ollamaFetchFn?: typeof fetch;
}

export class OcrProviderRouter {
  constructor(
    private readonly store: PcNodeStore,
    private readonly options: OcrRouterOptions = {},
  ) {}

  resolveProvider(mode: OcrMode): IOcrProvider {
    if (mode === 'off') {
      return new NoopOcrProvider();
    }
    const settings = this.store.getSettings();
    if (mode === 'gemini') {
      return new GeminiOcrProvider({
        apiKey: settings.geminiApiKey ?? '',
        model: settings.geminiModel,
        ...(this.options.geminiFetchFn ? { fetchFn: this.options.geminiFetchFn } : {}),
      });
    }
    return new OllamaOcrProvider({
      baseUrl: settings.ollamaBaseUrl,
      model: settings.ollamaModel,
      ...(this.options.ollamaFetchFn ? { fetchFn: this.options.ollamaFetchFn } : {}),
    });
  }

  async checkProviders(): Promise<{
    gemini: { available: boolean; model: string };
    ollama: { available: boolean; baseUrl: string; model: string };
  }> {
    const settings = this.store.getSettings();
    const geminiProvider = this.resolveProvider('gemini');
    const ollamaProvider = this.resolveProvider('ollama-local');
    const [geminiAvailable, ollamaAvailable] = await Promise.all([
      geminiProvider.isAvailable(),
      ollamaProvider.isAvailable(),
    ]);
    return {
      gemini: { available: geminiAvailable, model: settings.geminiModel },
      ollama: {
        available: ollamaAvailable,
        baseUrl: settings.ollamaBaseUrl,
        model: settings.ollamaModel,
      },
    };
  }
}
