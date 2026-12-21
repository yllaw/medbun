import type { ServerResponse } from 'node:http';

type ResponseState = Pick<ServerResponse, 'writableLength' | 'writableNeedDrain' | 'destroyed' | 'writableEnded' | 'getHeader'>;

export function brotliWrite(write: ServerResponse['write']) {
  return function (this: ResponseState, ...args: unknown[]): boolean {
    if (Reflect.apply(write, this, args)) return true;
    // Bun 1.5.0 can report backpressure with an empty buffer and never emit drain.
    // Only continue the compression middleware's single-argument Brotli writes.
    return args.length === 1 && this.writableLength === 0 && this.writableNeedDrain &&
      !this.destroyed && !this.writableEnded && this.getHeader('content-encoding') === 'br';
  };
}
