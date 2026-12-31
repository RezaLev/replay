export interface D1Meta {
  changes?: number;
  duration?: number;
  last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface R2Range {
  offset?: number;
  length?: number;
  suffix?: number;
}

export interface R2GetOptions {
  range?: R2Range | Headers;
}

export interface R2HTTPMetadata {
  contentType?: string;
}

export interface R2PutOptions {
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

export interface R2Object {
  key: string;
  size: number;
  etag?: string;
  httpMetadata?: R2HTTPMetadata;
}

export interface R2ObjectBody extends R2Object {
  body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2Bucket {
  head(key: string): Promise<R2Object | null>;
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | null,
    options?: R2PutOptions,
  ): Promise<R2Object | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface Fetcher {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Extra mail headers, e.g. List-Unsubscribe. */
  headers?: Record<string, string>;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export interface WorkerEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS?: Fetcher;
  MAILER?: EmailSender;
  SHARE_PUBLIC_URL?: string;
  R2_ACCOUNT_ID?: string;
  R2_ENDPOINT?: string;
  R2_REGION?: string;
  R2_BUCKET?: string;
  R2_BUCKET_NAME?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_MAX_BYTES?: string;
  /** Branding shown in the UI and emails. APP_NAME defaults to "Replay"; APP_ORG (owner shown in the footer) is optional. */
  APP_NAME?: string;
  APP_ORG?: string;
  /** Email via Resend's HTTP API (works on Workers and Node). MAIL_FROM e.g. "Replay <noreply@example.com>". */
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  /** How long a batch must be quiet before its "failed tests" email, in ms (default 10 minutes; tests shorten it). */
  BATCH_EMAIL_QUIET_MS?: string;
  /** "Sign in with Google" is shown only when both are set. Redirect URI: <public URL>/api/auth/google/callback */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Timebox integration (workers/lib/timebox.ts): 32 random bytes as base64. Not set = off, the UI only offers copying. */
  TIMEBOX_TOKEN_KEY?: string;
  /** Timebox API address; default https://api.timebox.id. */
  TIMEBOX_BASE_URL?: string;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}
