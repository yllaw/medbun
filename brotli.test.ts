import { expect, test } from 'bun:test';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { brotliWrite } from './brotli.ts';

function response(encoding = 'br') {
  return {
    writableNeedDrain: true, writableLength: 0, destroyed: false, writableEnded: false,
    getHeader: (name: string) => name === 'content-encoding' ? encoding : undefined,
    write: brotliWrite(() => false),
  };
}

test('Brotli can send the final bytes when Bun declines a write with nothing left to drain', () => {
  const body = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const encoded = brotliCompressSync(body);
  const sent: Buffer[] = [];
  const res = response();
  res.write = brotliWrite(function (this: unknown, chunk: Buffer) {
    expect(this).toBe(res);
    sent.push(chunk);
    return false;
  });
  // The compression middleware pauses on false and waits for a drain that never arrives.
  for (const chunk of [encoded.subarray(0, -36), encoded.subarray(-36)]) {
    if (!res.write(chunk)) break;
  }
  expect(sent).toHaveLength(2);
  expect(brotliDecompressSync(Buffer.concat(sent))).toEqual(body);
});

test('preserve backpressure, closed responses and other encodings', () => {
  for (const res of [
    { ...response(), writableLength: 1 },
    { ...response(), writableNeedDrain: false },
    { ...response(), destroyed: true },
    { ...response(), writableEnded: true },
    response('gzip'), response('identity'),
  ]) {
    expect(res.write('chunk')).toBe(false);
  }
});

test('preserve successful writes even when other bytes are queued', () => {
  const res = { ...response('gzip'), writableLength: 1024, write: brotliWrite(() => true) };
  expect(res.write('chunk')).toBe(true);
});

test('forward callback writes unchanged', () => {
  const res = response();
  const callback = () => {};
  res.write = brotliWrite((...args: unknown[]) => {
    expect(args).toEqual(['chunk', 'utf8', callback]);
    return false;
  });
  expect(res.write('chunk', 'utf8', callback)).toBe(false);
});
