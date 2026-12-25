import type { Child, PropsWithChildren } from "hono/jsx";
import type { Config } from "../config.ts";
import type { Kind, Status } from "../store.ts";

export type Viewer = { personId: string; email: string; owner: boolean } | null;
export type Page = { config: Config; viewer: Viewer; assetVersion: string; hideBranding?: boolean; legalBaseUrl?: string };

export const LegalLinks = ({ baseUrl }: { baseUrl: string }) => (
  <span class="meta">
    <a href={`${baseUrl}/terms`}>Terms</a>
    <a href={`${baseUrl}/privacy`}>Privacy</a>
    <a href={`${baseUrl}/dpa`}>DPA</a>
  </span>
);

/** What people paste into their coding agent. The README and the docs show the same line. */
export const SELF_HOST = "Set up Frondback for this product. Read https://raw.githubusercontent.com/PalmtreeBranch/frondback/main/SETUP.md and follow it.";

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

export const Chevron = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

export const kindLabel = (kind: Kind) => ({ bug: "Bug", idea: "Idea", comment: "Comment" })[kind];

export function statusLabel(status: Status, kind: Kind) {
  if (status === "done") return { bug: "Fixed", idea: "Shipped", comment: "Done" }[kind];
  if (status === "declined") return { bug: "Won't fix", idea: "Not planned", comment: "Closed" }[kind];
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

export function Shell({
  title,
  description,
  indexable,
  version,
  scripts,
  wide,
  brand,
  nav,
  foot,
  children,
}: PropsWithChildren<{
  title: string;
  description?: string;
  indexable?: boolean;
  version: string;
  scripts?: Child;
  wide?: boolean;
  brand: { href: string; label: string };
  nav: Child;
  foot: Child;
}>) {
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
        <link rel="preload" href="/fonts/geist-400.woff2" as="font" type="font/woff2" crossorigin="" />
        <link rel="stylesheet" href={`/styles.css?v=${version}`} />
        <script src={`/app.js?v=${version}`} defer></script>
        {scripts}
      </head>
      <body class={wide ? "wide" : undefined}>
        <a class="skip" href="#main">
          Skip to content
        </a>
        <header class="top">
          <div class="page">
            <a class="brand" href={brand.href}>
              <Mark size={16} />
              <span>{brand.label}</span>
            </a>
            <nav aria-label="Main">{nav}</nav>
          </div>
        </header>
        <main id="main" class="page">
          {children}
        </main>
        <footer class="foot">
          <div class="page">{foot}</div>
        </footer>
      </body>
    </html>
  );
}

export function Layout({
  page,
  section,
  children,
  ...rest
}: PropsWithChildren<{
  page: Page;
  title: string;
  description?: string;
  section?: "board" | "inbox" | "settings";
  indexable?: boolean;
  scripts?: Child;
}>) {
  const { config, viewer, assetVersion, hideBranding, legalBaseUrl } = page;
  const current = (name: string) => (section === name ? "page" : undefined);
  const mainSite = config.siteOrigins.find((site) => !site.includes("*"));
  return (
    <Shell
      {...rest}
      version={assetVersion}
      brand={{ href: "/", label: `${config.name} feedback` }}
      nav={
        <>
          <a href="/" aria-current={current("board")}>
            Ideas
          </a>
          {viewer?.owner ? (
            <>
              <a href="/inbox" aria-current={current("inbox")}>
                Inbox
              </a>
              <a href="/settings" aria-current={current("settings")}>
                Settings
              </a>
            </>
          ) : null}
          {viewer ? (
            <form method="post" action="/sign-out">
              <button type="submit">Sign out</button>
            </form>
          ) : (
            <a href="/sign-in">Sign in</a>
          )}
        </>
      }
      foot={
        <>
          {hideBranding ? (
            <span></span>
          ) : (
            <span>
              Runs on <a href={config.sourceUrl}>Frondback</a>, free and open source
            </span>
          )}
          {!hideBranding && legalBaseUrl ? <LegalLinks baseUrl={legalBaseUrl} /> : null}
          {mainSite ? <a href={mainSite}>Back to {config.name}</a> : null}
        </>
      }
    >
      {children}
    </Shell>
  );
}
