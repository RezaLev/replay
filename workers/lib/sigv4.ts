import { bytesToHex, sha256Hex } from './types.ts';

export interface R2S3Credentials {
  accountId?: string;
  endpoint?: string;
  region?: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const enc = new TextEncoder();

async function hmacRaw(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const keyBytes = key instanceof Uint8Array ? key : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, enc.encode(data));
}

// The key only changes with the day: one upload signs up to 301 URLs, and Workers have little CPU time per request.
let lastKey: { id: string; key: ArrayBuffer } | null = null;

async function signingKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Promise<ArrayBuffer> {
  const id = [secretAccessKey, dateStamp, region, service].join('\n');
  if (lastKey?.id === id) return lastKey.key;
  const kDate = await hmacRaw(enc.encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacRaw(kDate, region);
  const kService = await hmacRaw(kRegion, service);
  const key = await hmacRaw(kService, 'aws4_request');
  lastKey = { id, key };
  return key;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3KeyPath(key: string): string {
  return key.split('/').map(encodeRfc3986).join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

/** Headers to lock into a presigned PUT: the client must send exactly these values or R2/S3 answers 403. */
export interface PresignPutHeaders {
  /** Signed as `content-type`. */
  contentType?: string;
  /** Signed as `content-length` (exact byte count of the body). */
  contentLength?: number;
}

/**
 * Generates an AWS SigV4 query-presigned PUT URL for Cloudflare R2 / S3 using Web Crypto.
 * Always signs `host`; `content-type` and `content-length` are signed too when given
 * (X-Amz-SignedHeaders=content-length;content-type;host), so the holder cannot change type or size.
 */
export async function presignR2PutUrl(
  creds: R2S3Credentials,
  objectKey: string,
  expiresSeconds = 600,
  now = new Date(),
  lock: PresignPutHeaders = {},
): Promise<string> {
  const region = creds.region || 'auto';
  const service = 's3';
  const rawEndpoint = creds.endpoint || (creds.accountId ? `https://${creds.accountId}.r2.cloudflarestorage.com` : '');
  const endpointUrl = new URL(rawEndpoint);
  const host = endpointUrl.host;
  const basePath = endpointUrl.pathname.replace(/\/+$/, '');
  const canonicalUri = `${basePath}/${encodeRfc3986(creds.bucketName)}/${encodeS3KeyPath(objectKey.replace(/^\/+/, ''))}`;
  const { amzDate, dateStamp } = formatAmzDate(now);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const clampedExpiry = Math.min(604800, Math.max(1, Math.floor(expiresSeconds)));
  // Canonical headers: lowercase names, sorted, `name:value\n` each.
  const headers: [string, string][] = [];
  if (lock.contentLength !== undefined) headers.push(['content-length', String(Math.floor(lock.contentLength))]);
  if (lock.contentType) headers.push(['content-type', lock.contentType.trim()]);
  headers.push(['host', host]);
  const signedHeaders = headers.map(([k]) => k).join(';');

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${creds.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(clampedExpiry)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];
  queryParams.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = queryParams.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');
  const canonicalHeaders = headers.map(([k, v]) => `${k}:${v}\n`).join('');
  const canonicalRequest = ['PUT', canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const key = await signingKey(creds.secretAccessKey, dateStamp, region, service);
  const signature = bytesToHex(new Uint8Array(await hmacRaw(key, stringToSign)));

  return `${endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
