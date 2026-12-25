# Next.js and React

Frondback loads as one deferred script and a standard custom element, so it needs no React package or build plugin. This guide covers Next.js App Router, TypeScript types, first-party proxying and strict Content-Security-Policy headers.

## 1. TypeScript types

Drop a `frondback.d.ts` file into your project root (or `src/types/frondback.d.ts`) so TypeScript knows `window.Frondback`, `window.frondbackQueue`, the `<frondback-form>` JSX element and the document events:

```ts
export type FrondbackKind = "bug" | "idea" | "comment";

export interface FrondbackOpenOptions {
  kind?: FrondbackKind;
  title?: string;
  message?: string;
  source?: string;
  error?: unknown;
  details?: Record<string, string | number | boolean>;
}

export interface FrondbackAskOptions extends FrondbackOpenOptions {
  id: string;
  text?: string;
  button?: string;
  every?: number;
  force?: boolean;
}

export interface FrondbackApi {
  open(options?: FrondbackKind | FrondbackOpenOptions): void;
  close(): void;
  ask(options: FrondbackAskOptions): void;
  identify(token: string | null | undefined | (() => string | null | undefined | Promise<string | null | undefined>)): void;
  destroy(): void;
}

type FrondbackCall =
  | ["open", (FrondbackKind | FrondbackOpenOptions)?]
  | ["close"]
  | ["ask", FrondbackAskOptions]
  | ["identify", Parameters<FrondbackApi["identify"]>[0]]
  | ["destroy"];

declare global {
  interface Window {
    Frondback?: FrondbackApi;
    frondbackQueue?: { push(...calls: FrondbackCall[]): unknown } | FrondbackCall[];
  }

  interface DocumentEventMap {
    "frondback:opened": CustomEvent<{ source?: string }>;
    "frondback:closed": CustomEvent<Record<string, never>>;
    "frondback:asked": CustomEvent<{ id: string }>;
    "frondback:sent": CustomEvent<{ kind: FrondbackKind; number?: number; source?: string }>;
  }
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "frondback-form": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        kind?: FrondbackKind;
        source?: string;
        "title-text"?: string;
      };
    }
  }
}
```

## 2. Load the widget in App Router

Add the script in `app/layout.tsx` using `next/script`. Use `data-exclude-paths` to keep the widget and error listener off sensitive routes during client-side navigation:

```tsx
import Script from "next/script";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script
          src={`${process.env.NEXT_PUBLIC_FRONDBACK_URL}/widget.js`}
          data-identity-url="/api/frondback"
          data-exclude-paths="/admin,/checkout,/billing"
          strategy="afterInteractive"
        />
      </body>
    </html>
  );
}
```

If you unmount a private subtree manually in a single-page app, you can also call `window.Frondback?.destroy()` to remove the floating element and unhook global listeners.

Don't forget to allow your Vercel preview URLs in `FRONDBACK_SITE_URL` (for example `https://app.example.com, https://*-yourteam.vercel.app`).

## 3. Sign in your users

Create `app/api/frondback/route.ts` using your server session and `FRONDBACK_IDENTITY_KEY`. See [Signed-in users](signed-in-users.md) for the security rules.

```ts
import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";

function signToken(user: { id: string | number; email?: string | null; name?: string | null }) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: String(user.id),
    email: user.email ?? undefined,
    name: user.name ?? undefined,
    exp: Math.floor(Date.now() / 1000) + 600,
  })}`;
  const sig = createHmac("sha256", process.env.FRONDBACK_IDENTITY_KEY!).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export async function GET() {
  // Replace with your own server session check (Auth.js, Supabase Auth, Clerk, Lucia, etc.)
  const user = null as { id: string; email?: string; name?: string } | null;
  return NextResponse.json(
    { token: user ? signToken(user) : null },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
```

## 4. First-party proxy (optional)

To avoid ad-blocker interference on third-party domains and keep your Content-Security-Policy locked to `'self'`, proxy `/feedback/*` through `next.config.ts` and pass `data-api="/feedback"` on the script tag:

```ts
import type { NextConfig } from "next";

const frondback = process.env.NEXT_PUBLIC_FRONDBACK_URL ?? "https://feedback.example.com";

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      { source: "/feedback/widget.js", destination: `${frondback}/widget.js` },
      { source: "/feedback/widget-screenshot.js", destination: `${frondback}/widget-screenshot.js` },
      { source: "/feedback/api/feedback", destination: `${frondback}/api/feedback` },
    ];
  },
};

export default nextConfig;
```

```tsx
<Script
  src={"/feedback/widget.js"}
  data-api="/feedback"
  data-identity-url="/api/frondback"
  data-exclude-paths="/admin,/checkout"
  strategy="afterInteractive"
/>
```

## 5. Strict Content-Security-Policy

Frondback uses Shadow DOM with `adoptedStyleSheets`, so it never needs `style-src 'unsafe-inline'`. The lazy screenshot tool renders the DOM through an inline SVG `data:` image and an optional `blob:` Web Worker.

- **Subdomain mode (`https://feedback.example.com`):**
  - `script-src 'self' https://feedback.example.com`
  - `connect-src 'self' https://feedback.example.com`
  - `img-src 'self' data: blob:`
  - `worker-src 'self' blob:`
- **First-party proxy mode (`/feedback/*`):**
  - `script-src 'self'`
  - `connect-src 'self'`
  - `img-src 'self' data: blob:`
  - `worker-src 'self' blob:`

## 6. Bridge with FrondSight analytics

If your app also uses FrondSight, forward Frondback events and attach the active FrondSight visit ID to bug reports so your coding agent can correlate a report with the visitor's journey:

```ts
document.addEventListener("frondback:sent", (event) => {
  const track = (window as Window & { frondsight?: (cmd: string, name: string, props?: object) => void }).frondsight;
  track?.("track", "feedback_sent", { kind: event.detail.kind, source: event.detail.source ?? "" });
});
```

The client widget under `src/widget/` is licensed under [MIT](../src/widget/LICENSE), so embedding or bundling it puts no AGPL obligations on your product.
