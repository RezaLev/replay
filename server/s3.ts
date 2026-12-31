import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { R2Bucket, R2GetOptions, R2Object, R2ObjectBody, R2PutOptions } from '../workers/env.d.ts';

export interface S3BucketConfig {
  endpoint: string;
  region: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e.$metadata?.httpStatusCode === 404 ||
    e.name === 'NotFound' ||
    e.name === 'NoSuchKey' ||
    e.Code === 'NoSuchKey'
  );
}

function toWebStream(body: unknown): ReadableStream<Uint8Array> {
  if (!body) {
    return new ReadableStream<Uint8Array>({ start(c) { c.close(); } });
  }
  if (body instanceof ReadableStream) {
    return body as ReadableStream<Uint8Array>;
  }
  const maybeSdkBody = body as { transformToWebStream?: () => ReadableStream<Uint8Array> };
  if (typeof maybeSdkBody.transformToWebStream === 'function') {
    return maybeSdkBody.transformToWebStream();
  }
  if (body instanceof Readable) {
    return Readable.toWeb(body) as ReadableStream<Uint8Array>;
  }
  if (body instanceof Uint8Array) {
    const copy = new Uint8Array(body);
    return new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(copy);
        c.close();
      },
    });
  }
  throw new Error('Unsupported S3 response body stream');
}

async function toPutBody(
  value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | null,
): Promise<Uint8Array | string> {
  if (value === null) return new Uint8Array(0);
  if (typeof value === 'string') return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(await new Response(value).arrayBuffer());
}

export function createS3R2Bucket(config: S3BucketConfig): R2Bucket {
  const client = new S3Client({
    region: config.region || 'auto',
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    forcePathStyle: config.forcePathStyle ?? false,
  });

  return {
    async head(key: string): Promise<R2Object | null> {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: config.bucketName, Key: key }));
        return {
          key,
          size: Number(res.ContentLength ?? 0),
          etag: res.ETag,
          httpMetadata: res.ContentType ? { contentType: res.ContentType } : undefined,
        };
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },

    async get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null> {
      let rangeHeader: string | undefined;
      if (options?.range && 'offset' in options.range) {
        const start = Math.max(0, options.range.offset ?? 0);
        if (options.range.length != null) {
          const end = start + Math.max(0, options.range.length) - 1;
          rangeHeader = `bytes=${start}-${end}`;
        } else {
          rangeHeader = `bytes=${start}-`;
        }
      }
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: config.bucketName,
            Key: key,
            Range: rangeHeader,
          }),
        );
        const stream = toWebStream(res.Body);
        const size = Number(res.ContentLength ?? 0);
        return {
          key,
          size,
          etag: res.ETag,
          httpMetadata: res.ContentType ? { contentType: res.ContentType } : undefined,
          body: stream,
          text: () => new Response(stream).text(),
          json: <T = unknown>() => new Response(stream).json() as Promise<T>,
          arrayBuffer: () => new Response(stream).arrayBuffer(),
        };
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },

    async put(
      key: string,
      value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | null,
      options?: R2PutOptions,
    ): Promise<R2Object | null> {
      const body = await toPutBody(value);
      const size = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
      const res = await client.send(
        new PutObjectCommand({
          Bucket: config.bucketName,
          Key: key,
          Body: body,
          ContentLength: size,
          ContentType: options?.httpMetadata?.contentType,
          Metadata: options?.customMetadata,
        }),
      );
      return {
        key,
        size,
        etag: res.ETag,
        httpMetadata: options?.httpMetadata,
      };
    },

    async delete(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      if (list.length === 0) return;
      if (list.length === 1) {
        await client.send(new DeleteObjectCommand({ Bucket: config.bucketName, Key: list[0] }));
        return;
      }
      for (let i = 0; i < list.length; i += 1000) {
        const chunk = list.slice(i, i + 1000);
        const res = await client.send(
          new DeleteObjectsCommand({
            Bucket: config.bucketName,
            Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        // S3 answers 200 even when single keys failed; callers must not drop the row of a file that is still there.
        if (res.Errors?.length) throw new Error(`Gagal menghapus ${res.Errors.length} objek (${res.Errors[0].Code}: ${res.Errors[0].Key})`);
      }
    },
  };
}

export function readS3ConfigFromEnv(env: Record<string, string | undefined> = process.env): S3BucketConfig {
  const endpoint =
    env.R2_ENDPOINT ||
    env.S3_ENDPOINT ||
    (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
  const bucketName = env.R2_BUCKET || env.R2_BUCKET_NAME || env.S3_BUCKET || '';
  const accessKeyId = env.R2_ACCESS_KEY_ID || env.S3_ACCESS_KEY_ID || '';
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY || env.S3_SECRET_ACCESS_KEY || '';
  const region = env.R2_REGION || env.S3_REGION || 'auto';
  const forcePathStyle = env.R2_FORCE_PATH_STYLE === 'true' || env.S3_FORCE_PATH_STYLE === 'true';

  if (!endpoint || !bucketName || !accessKeyId || !secretAccessKey) {
    throw new Error('Konfigurasi storage R2/S3 belum lengkap (butuh R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).');
  }

  return { endpoint, region, bucketName, accessKeyId, secretAccessKey, forcePathStyle };
}
