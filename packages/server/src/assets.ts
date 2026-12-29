// Entry assets (specbook-010): images and attachments referenced as `assets/<name>` in an entry's Markdown.
// Bytes live in the private COS bucket (app-hosting: never through tx04); the server answers
// `GET /api/entries/:slug/assets/:name` with a 302 to a signed COS URL. Without COS (dev, tests) the bytes go to
// a local directory and are served directly. COS signing is the SDK-free HMAC-SHA1 of intake/assay.
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Db } from "./db/index.ts";
import { HttpError } from "./util.ts";

export const MAX_ASSET_BYTES = 20 * 1024 * 1024;
export const ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  zip: "application/zip",
};

export function assetType(name: string): string {
  return TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

export interface BlobStore {
  readonly kind: "cos" | "local";
  put(key: string, body: Uint8Array, type: string): Promise<void>;
  /** A signed URL (COS), or null when the server serves the bytes itself (local). */
  url(key: string, version: string): string | null;
  read(key: string): Promise<Uint8Array>;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
function checkKey(key: string): string {
  if (!KEY.test(key) || key.includes("..") || key.includes("//")) throw new Error(`bad blob key: ${key}`);
  return key;
}

export function localBlobs(dir: string): BlobStore {
  return {
    kind: "local",
    async put(key, body) {
      const f = join(dir, checkKey(key));
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, body);
    },
    url: () => null,
    async read(key) {
      return new Uint8Array(readFileSync(join(dir, checkKey(key))));
    },
  };
}

/** The COS `Authorization` value for `method path` with no signed headers or parameters. */
export function cosAuth(secretId: string, secretKey: string, method: string, pathname: string, start: number, end: number): string {
  const keyTime = `${start};${end}`;
  const signKey = createHmac("sha1", secretKey).update(keyTime).digest("hex");
  const httpString = `${method.toLowerCase()}\n${pathname}\n\n\n`;
  const stringToSign = `sha1\n${keyTime}\n${createHash("sha1").update(httpString).digest("hex")}\n`;
  const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");
  return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=&q-url-param-list=&q-signature=${signature}`;
}

const DAY = 86_400;

export interface CosOptions {
  bucket: string;
  region: string;
  secretId: string;
  secretKey: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** How long a signed GET URL is valid (default 1 day; the URL is stable within a UTC day so browsers cache it). */
  urlDays?: number;
}

export function cosBlobs(o: CosOptions): BlobStore {
  const host = `${o.bucket}.cos.${o.region}.myqcloud.com`;
  const doFetch = o.fetch ?? fetch;
  const now = () => Math.floor((o.now?.() ?? Date.now()) / 1000);
  return {
    kind: "cos",
    async put(key, body, type) {
      const p = `/${checkKey(key)}`;
      const t = now();
      const res = await doFetch(`https://${host}${p}`, {
        method: "PUT",
        headers: { authorization: cosAuth(o.secretId, o.secretKey, "PUT", p, t - 60, t + 3600), "content-type": type, "cache-control": "private, max-age=31536000, immutable" },
        body: body as unknown as BodyInit,
        signal: AbortSignal.timeout(300_000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`COS PUT ${key}: ${res.status} ${/<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? ""}`.trim());
      }
      await res.arrayBuffer().catch(() => undefined);
    },
    url(key, version) {
      const p = `/${checkKey(key)}`;
      const start = Math.floor(now() / DAY) * DAY;
      const auth = cosAuth(o.secretId, o.secretKey, "GET", p, start, start + (o.urlDays ?? 1) * DAY + DAY);
      const q = auth
        .split("&")
        .map((pair) => {
          const at = pair.indexOf("=");
          return `${pair.slice(0, at)}=${encodeURIComponent(pair.slice(at + 1))}`;
        })
        .join("&");
      return `https://${host}${p}?v=${encodeURIComponent(version)}&${q}`;
    },
    async read(key) {
      const p = `/${checkKey(key)}`;
      const t = now();
      const res = await doFetch(`https://${host}${p}`, { headers: { authorization: cosAuth(o.secretId, o.secretKey, "GET", p, t - 60, t + 3600) } });
      if (!res.ok) throw new Error(`COS GET ${key}: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

/** `SPECBOOK_COS_{BUCKET,REGION,SECRET_ID,SECRET_KEY}` all set → COS; else local files under `localDir`. */
export function blobsFromEnv(env: Record<string, string | undefined>, localDir: string): BlobStore {
  const [bucket, region, secretId, secretKey] = ["SPECBOOK_COS_BUCKET", "SPECBOOK_COS_REGION", "SPECBOOK_COS_SECRET_ID", "SPECBOOK_COS_SECRET_KEY"].map((k) => env[k]);
  if (bucket && region && secretId && secretKey) return cosBlobs({ bucket, region, secretId, secretKey });
  return localBlobs(localDir);
}

export interface AssetRow {
  id: string;
  idea_id: string;
  name: string;
  storage_key: string;
  content_type: string;
  bytes: number;
  sha256: string;
  uploaded_by: string;
  created_at: string;
}

/** Stores an asset (a new upload under the same name replaces it). Keys carry the hash, so old URLs stay valid. */
export async function putAsset(db: Db, blobs: BlobStore, idea: { id: string; slug: string }, name: string, body: Uint8Array, uploadedBy: string, type?: string) {
  if (!ASSET_NAME_RE.test(name)) throw new HttpError(400, "asset name must be letters, digits, . _ - (max 128), e.g. screenshot.png");
  if (!body.length) throw new HttpError(400, "empty file");
  if (body.length > MAX_ASSET_BYTES) throw new HttpError(413, `asset is larger than ${MAX_ASSET_BYTES} bytes`);
  const sha = createHash("sha256").update(body).digest("hex");
  const contentType = type && /^[\w.+-]+\/[\w.+-]+/.test(type) && type !== "application/octet-stream" ? type : assetType(name);
  const key = `entries/${idea.id}/${sha.slice(0, 16)}-${name}`;
  await blobs.put(key, body, contentType);
  const { rows } = await db.query<AssetRow>(
    `INSERT INTO entry_assets (idea_id, name, storage_key, content_type, bytes, sha256, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (idea_id, name) DO UPDATE SET storage_key = EXCLUDED.storage_key, content_type = EXCLUDED.content_type,
       bytes = EXCLUDED.bytes, sha256 = EXCLUDED.sha256, uploaded_by = EXCLUDED.uploaded_by, created_at = now()
     RETURNING *`,
    [idea.id, name, key, contentType, body.length, sha, uploadedBy],
  );
  return rows[0];
}

export async function findAsset(db: Db, ideaId: string, name: string): Promise<AssetRow> {
  const { rows } = await db.query<AssetRow>(`SELECT * FROM entry_assets WHERE idea_id = $1 AND name = $2`, [ideaId, name]);
  if (!rows[0]) throw new HttpError(404, `asset not found: ${name}`);
  return rows[0];
}
