import type { Child, PropsWithChildren } from "hono/jsx";
import type { Config } from "../config.ts";
import type { Kind, Status } from "../store.ts";

export type Viewer = { personId: string; email: string; owner: boolean } | null;
export type Page = { config: Config; viewer: Viewer; assetVersion: string };

export const STEM = "M16 4C27 4 36 13 36 24V92H16Z";
export const RETURN = "M44 36H52C68 36 80 48 80 64S68 92 52 92C48 92 44 88 44 84V72H52C56.4 72 60 68.4 60 64S56.4 56 52 56H44Z";

/** A tall leaflet and one that grows out and curves back to it: a b, for what comes back. */
export const Mark = ({ size = 24, label }: { size?: number; label?: string }) => (
  <svg
    class="mark"
    viewBox="16 4 64 88"
    width={size}
    height={Math.round((size * 88) / 64)}
    {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" })}
  >
    <path class="mark-stem" d={STEM} />
    <path class="mark-branch" d={RETURN} />
  </svg>
);

export function statusLabel(status: Status, kind: Kind) {
  if (status === "done") return kind === "bug" ? "Fixed" : "Shipped";
  if (status === "declined") return kind === "bug" ? "Won't fix" : "Not planned";
  return { open: "Open", planned: "Planned", in_progress: "In progress" }[status];
}

export const When = ({ date }: { date: Date }) => (
  <time datetime={date.toISOString()}>
    {date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}
  </time>
);

export const Paragraphs = ({ text }: { text: string }) => (
  <>
    {text
      .split(/\n{2,}/)
      .filter((part) => part.trim())
      .map((part) => (
        <p class="prose">{part}</p>
      ))}
  </>
);

export const Notice = ({ tone, children }: PropsWithChildren<{ tone?: "error" }>) => (
  <p class="notice" data-tone={tone} role={tone === "error" ? "alert" : "status"}>
    {children}
  </p>
);

export function Layout({
  page,
  title,
  description,
  hero,
  section,
  indexable,
  children,
}: PropsWithChildren<{
  page: Page;
  title: string;
  description?: string;
  hero?: Child;
  section?: "board" | "inbox";
  indexable?: boolean;
}>) {
  const { config, viewer, assetVersion } = page;
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title}</title>
        {description ? <meta name="description" content={description} /> : null}
        {indexable ? null : <meta name="robots" content="noindex" />}
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="preload" href="/fonts/familjen-500.woff2" as="font" type="font/woff2" crossorigin="" />
        <link rel="stylesheet" href={`/styles.css?v=${assetVersion}`} />
        {section === "inbox" ? <script src={`/app.js?v=${assetVersion}`} defer></script> : null}
      </head>
      <body>
        <a class="skip" href="#main">
          Skip to content
        </a>
        <div class="field">
          <header class="wrap top">
            <a class="brand" href="/">
              <Mark size={24} />
              <span>{config.name} feedback</span>
            </a>
            <nav aria-label="Main">
              <a href="/" aria-current={section === "board" ? "page" : undefined}>
                Ideas
              </a>
              {viewer?.owner ? (
                <a href="/inbox" aria-current={section === "inbox" ? "page" : undefined}>
                  Inbox
                </a>
              ) : null}
              {viewer ? (
                <form method="post" action="/sign-out">
                  <button class="linklike" type="submit">
                    Sign out
                  </button>
                </form>
              ) : (
                <a href="/sign-in">Sign in</a>
              )}
            </nav>
          </header>
          {hero}
        </div>
        <main id="main" class="wrap">
          {children}
        </main>
        <footer class="wrap foot">
          <span>
            Runs on <a href={config.sourceUrl}>Frondback</a>, free and open source
          </span>
          {config.siteOrigins[0] ? <a href={config.siteOrigins[0]}>Back to {config.name}</a> : null}
        </footer>
      </body>
    </html>
  );
}
