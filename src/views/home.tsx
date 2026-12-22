import type { PropsWithChildren } from "hono/jsx";
import type { Server } from "../config.ts";
import { assetVersion } from "../http.ts";
import { Notice, Shell } from "./shared.tsx";

export type StartForm = { name: string; site: string; email: string };

const SELF_HOST = "Set up Frondback for this product. Read https://raw.githubusercontent.com/PalmtreeBranch/frondback/main/SETUP.md and follow it.";

const Frame = ({ server, title, description, indexable, children }: PropsWithChildren<{ server: Server; title: string; description?: string; indexable?: boolean }>) => (
  <Shell
    title={title}
    description={description}
    indexable={indexable}
    version={assetVersion}
    wide
    brand={{ href: server.url, label: "Frondback" }}
    nav={
      <>
        <a href={server.sourceUrl}>GitHub</a>
        <a href={`${server.url}/find`}>Find your inbox</a>
      </>
    }
    foot={
      <span>
        Free and open source under AGPL. <a href={server.sourceUrl}>See the code</a>
      </span>
    }
  >
    {children}
  </Shell>
);

export const HomePage = ({ server, form, error }: { server: Server; form: StartForm; error?: string }) => (
  <Frame server={server} title="Frondback: feedback your agent can fix" description="Bug reports and ideas from inside your product, ready for your coding agent." indexable>
    <div class="front">
      <div>
        <h1>Feedback your agent can fix</h1>
        <p class="lead">People report bugs and share ideas inside your product. Your coding agent gets the page, the errors and a screenshot, and opens a pull request with the fix.</p>
      </div>
      <form class="card form" method="post" action="/start">
        <h2>Start with a hosted project</h2>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <label>
          Product name
          <input name="name" required minlength={2} maxlength={40} value={form.name} autocomplete="organization" />
        </label>
        <label>
          Its address
          <input name="site" required maxlength={200} value={form.site} placeholder="example.com" inputmode="url" autocomplete="url" />
        </label>
        <label>
          Your email
          <input name="email" type="email" required maxlength={254} value={form.email} autocomplete="email" />
        </label>
        <label class="trap" aria-hidden="true">
          Leave this empty
          <input name="website" tabindex={-1} autocomplete="off" />
        </label>
        <button class="button" type="submit">
          Create project
        </button>
      </form>
    </div>
    <section class="show" aria-label="How it works">
      <dl>
        <div>
          <dt>Put it where it fits</dt>
          <dd>Nothing shows until you place it. Open it from your own button, put the form in your settings, or ask when something breaks.</dd>
        </div>
        <div>
          <dt>Bugs stay private, ideas go public</dt>
          <dd>Reports land in your inbox. Ideas go on a board where others vote.</dd>
        </div>
        <div>
          <dt>You approve what users see</dt>
          <dd>Your agent sorts reports, links the pull request and suggests an answer. Nothing is sent until you say yes.</dd>
        </div>
      </dl>
      <img src="/widget.webp" width="880" height="1480" alt="The feedback form with a bug report and a screenshot where typed fields are covered" loading="lazy" />
    </section>
    <section class="column self" aria-labelledby="self">
      <h2 id="self">Rather host it yourself?</h2>
      <p class="lead">It is the same code. Paste this into your coding agent, in your product's project.</p>
      <div class="copy">
        <pre>
          <code>{SELF_HOST}</code>
        </pre>
        <button class="button secondary" type="button" data-copy={SELF_HOST}>
          Copy
        </button>
      </div>
    </section>
  </Frame>
);

export const FindPage = ({ server, email, error }: { server: Server; email: string; error?: string }) => (
  <Frame server={server} title="Find your inbox | Frondback">
    <div class="narrow stack">
      <div>
        <h1>Find your inbox</h1>
        <p class="lead">We email you the address of every project you own.</p>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <form class="form" method="post" action="/find">
        <label>
          Your email
          <input name="email" type="email" required maxlength={254} value={email} autocomplete="email" />
        </label>
        <button class="button" type="submit">
          Email me
        </button>
      </form>
    </div>
  </Frame>
);

export const HomeMessage = ({ server, title, body, action }: { server: Server; title: string; body: string; action?: { href: string; label: string } }) => (
  <Frame server={server} title={`${title} | Frondback`}>
    <div class="narrow stack">
      <div>
        <h1>{title}</h1>
        <p class="lead">{body}</p>
      </div>
      {action ? (
        <div>
          <a class="button" href={action.href}>
            {action.label}
          </a>
        </div>
      ) : null}
    </div>
  </Frame>
);
