import type { Screenshot, ScreenshotStore } from "./store.ts";

export type SupabaseStorageOptions = {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket: string;
};

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,80}$/;
const ALLOWED_MIMES = new Set(["image/webp", "image/png", "image/jpeg"]);

function cleanObjectKey(projectId: string, itemId: string): string {
  if (!SAFE_SEGMENT.test(projectId) || !SAFE_SEGMENT.test(itemId)) {
    throw new Error("Invalid screenshot storage key.");
  }
  return `${projectId}/${itemId}`;
}

/**
 * Stores bug screenshots in a private Supabase Storage bucket over HTTPS using native fetch.
 * Activated only when SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and FRONDBACK_STORAGE_BUCKET are set.
 */
export class SupabaseScreenshotStore implements ScreenshotStore {
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly bucket: string;

  constructor(options: SupabaseStorageOptions) {
    const parsed = new URL(options.supabaseUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("SUPABASE_URL must start with https://");
    }
    this.baseUrl = options.supabaseUrl.replace(/\/+$/, "");
    this.serviceRoleKey = options.serviceRoleKey.trim();
    this.bucket = options.bucket.trim();
    if (!this.serviceRoleKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is missing.");
    if (!this.bucket || !SAFE_SEGMENT.test(this.bucket)) {
      throw new Error("FRONDBACK_STORAGE_BUCKET must be a valid bucket name.");
    }
  }

  private objectUrl(projectId: string, itemId: string): string {
    const key = cleanObjectKey(projectId, itemId);
    return `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${key}`;
  }

  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${this.serviceRoleKey}`,
      apikey: this.serviceRoleKey,
      ...extra,
    };
  }

  async put(projectId: string, itemId: string, screenshot: Screenshot): Promise<void> {
    const response = await fetch(this.objectUrl(projectId, itemId), {
      method: "POST",
      headers: this.authHeaders({
        "content-type": screenshot.mime,
        "x-upsert": "true",
      }),
      body: new Uint8Array(screenshot.data),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Supabase Storage upload failed (${response.status}): ${detail.slice(0, 200)}`);
    }
  }

  async get(projectId: string, itemId: string): Promise<Screenshot | null> {
    const response = await fetch(this.objectUrl(projectId, itemId), {
      method: "GET",
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return null;
    if (response.status === 400) {
      const body = (await response.json().catch(() => null)) as { statusCode?: string | number; error?: string } | null;
      if (String(body?.statusCode) === "404" || body?.error?.toLowerCase().includes("not_found") || body?.error === "Not found") {
        return null;
      }
      throw new Error(`Supabase Storage read failed (400).`);
    }
    if (!response.ok) {
      throw new Error(`Supabase Storage read failed (${response.status}).`);
    }
    const rawType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const mime = ALLOWED_MIMES.has(rawType) ? rawType : "image/webp";
    const data = Buffer.from(await response.arrayBuffer());
    return { mime, data };
  }

  async delete(projectId: string, itemId: string): Promise<void> {
    const response = await fetch(this.objectUrl(projectId, itemId), {
      method: "DELETE",
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404 || response.status === 400 || response.ok) return;
    throw new Error(`Supabase Storage delete failed (${response.status}).`);
  }
}
