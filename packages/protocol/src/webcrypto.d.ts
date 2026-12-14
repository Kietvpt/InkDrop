// Minimal standard WebCrypto & Encoding ambient declarations
// Allows @inkdrop/protocol to compile strictly under ES2022 without Node or DOM globals.

interface InkDropCryptoKey {
  readonly type: string;
}

interface InkDropSubtleCrypto {
  digest(algorithm: 'SHA-256', data: BufferSource): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    keyData: BufferSource,
    algorithm: { name: 'HMAC'; hash: 'SHA-256' },
    extractable: boolean,
    keyUsages: ReadonlyArray<'sign' | 'verify'>,
  ): Promise<InkDropCryptoKey>;
  sign(algorithm: 'HMAC', key: InkDropCryptoKey, data: BufferSource): Promise<ArrayBuffer>;
}

interface InkDropWebCrypto {
  readonly subtle: InkDropSubtleCrypto;
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

declare class TextEncoder {
  encode(input?: string): Uint8Array;
}

declare class TextDecoder {
  constructor(label?: string, options?: { fatal?: boolean });
  decode(input?: BufferSource): string;
}

declare const crypto: InkDropWebCrypto;
