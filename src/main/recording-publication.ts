import type { Namespace } from './device-store.js';

/** Main-only writes held together until a recording's single durable publication. */
export interface RecordingBatch {
  put(namespace: Namespace, id: string, value: unknown): Promise<void>;
  putAttachment(id: string, ciphertext: Uint8Array): Promise<void>;
  promote(eligible: () => boolean, published: () => void): Promise<boolean>;
  discard(): Promise<void>;
}

/** The owning writer holds its serial queue until all later writers have prepared their records. */
export interface RecordingStep {
  batch: RecordingBatch;
  finish(): Promise<boolean>;
}

export interface RecordingSend {
  signal: AbortSignal;
  eligible(): boolean;
  batch: RecordingBatch;
  published(): void;
}
