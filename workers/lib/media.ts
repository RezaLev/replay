import type { R2Bucket, R2Object, R2ObjectBody } from '../env.d.ts';
import { parseByteRange } from './types.ts';

export async function serveR2Object(
  request: Request,
  bucket: R2Bucket,
  key: string,
  contentType: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const isHead = request.method === 'HEAD';
  const rangeHeader = request.headers.get('range');
  const allowRange = contentType.startsWith('video/');

  if (rangeHeader && allowRange) {
    const head = await bucket.head(key);
    if (!head) return new Response('Not found', { status: 404, headers: extraHeaders });
    const parsed = parseByteRange(rangeHeader, head.size);
    if (parsed === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${head.size}`, ...extraHeaders },
      });
    }
    if (parsed) {
      const length = parsed.end - parsed.start + 1;
      const obj = isHead ? null : await bucket.get(key, { range: { offset: parsed.start, length } });
      if (!isHead && !obj) return new Response('Not found', { status: 404, headers: extraHeaders });
      return new Response(isHead ? null : obj!.body, {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${parsed.start}-${parsed.end}/${head.size}`,
          'Content-Length': String(length),
          ...extraHeaders,
        },
      });
    }
  }

  if (isHead) {
    const head: R2Object | null = await bucket.head(key);
    if (!head) return new Response('Not found', { status: 404, headers: extraHeaders });
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        ...(allowRange ? { 'Accept-Ranges': 'bytes' } : {}),
        'Content-Length': String(head.size),
        ...extraHeaders,
      },
    });
  }

  const obj: R2ObjectBody | null = await bucket.get(key);
  if (!obj) return new Response('Not found', { status: 404, headers: extraHeaders });
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      ...(allowRange ? { 'Accept-Ranges': 'bytes' } : {}),
      'Content-Length': String(obj.size),
      ...extraHeaders,
    },
  });
}
