/**
 * A collector of the chunks of a body with a maximum size. The crawler (`readBody` of `crawler.ts`)
 * and the transport of `polite-crawler/api` (`fetchTransport`) use it. The module imports no
 * Node.js module, so the entry `polite-crawler/api` can use it in a browser.
 */

/**
 * The chunks of one body, with at most `max` bytes.
 */
export interface CappedBytes {
  /** This value is the number of bytes that the collector keeps. */
  readonly size: number;
  /**
   * This function adds a chunk. It gives false when the chunk goes past the maximum. The collector
   * then keeps the first part of the chunk, up to the maximum.
   */
  add(chunk: Uint8Array): boolean;
  /** This function gives the kept bytes as one new array, so no reader sees a shared buffer pool. */
  bytes(): Uint8Array;
}

/**
 * This function makes a collector that keeps at most `max` bytes.
 */
export const cappedBytes = (max: number): CappedBytes => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  return {
    get size() {
      return size;
    },
    add(chunk) {
      const room = max - size;
      if (chunk.length > room) {
        // the chunk that crosses the maximum gives its first part
        if (room > 0) {
          chunks.push(chunk.subarray(0, room));
          size += room;
        }
        return false;
      }
      chunks.push(chunk);
      size += chunk.length;
      return true;
    },
    bytes() {
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      return bytes;
    },
  };
};
