/**
 * The storage contract. Everything CloudNotes keeps (notes, media, settings files) goes through these few operations, so a
 * cloud only has to be taught them once, in an adapter (WebDAV today). A path is a list of folder/file names relative to the
 * notes base folder; the adapter decides how that is reached and keeps every path inside that folder.
 */

export interface StorageEntry {
  name: string;
  isDir: boolean;
  modified: string | null;
  /** Size in bytes (files only, when the storage reports it). */
  size?: number;
}

/** Part of a file, in bytes, both ends included. A missing `from` means "the last `to` bytes"; a missing `to` means "to the end". */
export interface ByteRange {
  from?: number;
  to?: number;
}

export type StorageRead =
  | { status: 'ok'; partial: boolean; body: ReadableStream<Uint8Array> | null; length: string | null; contentRange: string | null }
  | { status: 'notFound' }
  | { status: 'badRange' }
  | { status: 'error'; error: Error };

export interface Storage {
  /** Makes sure the notes base folder exists and can be used (checked once, then remembered); `force` checks again. */
  ensureReady(force?: boolean): Promise<void>;
  /** The direct children of a folder, or null when the folder does not exist. */
  list(path: string[]): Promise<StorageEntry[] | null>;
  /** A small text file, or null when it does not exist. `maxBytes` reads only the beginning. */
  readText(path: string[], maxBytes?: number): Promise<string | null>;
  writeText(path: string[], text: string): Promise<void>;
  /** A file as a stream (media), optionally only a range of it. Failures are returned, not thrown, so callers can try another place. */
  readFile(path: string[], range?: ByteRange, timeoutMs?: number): Promise<StorageRead>;
  /** Stores a file from a stream or a buffer (media). */
  writeFile(path: string[], body: ArrayBuffer | ReadableStream, contentType: string, timeoutMs?: number): Promise<void>;
  /** Creates a folder. Throws a conflict when the name is taken and a 404 when the parent is gone. */
  makeDir(path: string[]): Promise<void>;
  /** Creates a folder unless it is already there. `what` completes the sentence "could not …" in an error. */
  ensureDir(path: string[], what: string): Promise<void>;
  /** Deletes a file or folder (with everything in it). Missing is fine. */
  remove(path: string[], dir: boolean): Promise<void>;
  /** Moves a file or folder. Throws a conflict when something is already at the destination. */
  move(from: string[], to: string[], dir: boolean): Promise<void>;
}
