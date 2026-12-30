/** Something kept whole between runs, wherever this device keeps things. */
export interface KeptFile<T> {
  /** Nothing when it was never written, or cannot be read. */
  read(): T | undefined;
  write(value: T): void;
}
/** Lasts as long as the app. */
export function inMemory<T>(): KeptFile<T> {
  let kept: T | undefined;
  return { read: () => kept, write: (value) => void (kept = value) };
}
