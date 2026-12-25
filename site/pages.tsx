import { raw } from "hono/html";
import type { Child, PropsWithChildren } from "hono/jsx";
import { Marked, type Tokens } from "marked";
import { Mark, RETURN, SELF_HOST, STEM } from "../src/views/shared.tsx";

const REPO = "https://github.com/PalmtreeBranch/frondback";

/** The order in the menu. The file name is the address, and README.md is the first page. */
const DOCS = [
  ["README.md", "Get started"],
  ["placement.md", "Put it where it fits"],
  ["signed-in-users.md", "Signed-in users"],
  ["nextjs-integration.md", "Next.js and React"],
  ["inbox.md", "Work the inbox"],
  ["settings.md", "Settings"],
  ["privacy.md", "Privacy and security"],
  ["hosting-saas.md", "Host as a SaaS"],
] as const;
const docPath = (file: string) => (file === "README.md" ? "docs/" : `docs/${file.replace(/\.md$/, "")}/`);

type Input = { docs: Record<string, string>; address: string; widgetSize: number };

/** Links are relative to `root`, so the site also works below a folder. */
const Shell = ({ title, description, path, address, section, children }: PropsWithChildren<{ title: string; description: string; path: string; address: string; section?: "docs" }>) => {
  const root = "../".repeat(path.split("/").length - 1) || "./";
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        {address ? (
          <>
            <link rel="canonical" href={`${address}/${path}`} />
            <meta property="og:url" content={`${address}/${path}`} />
            <meta property="og:image" content={`${address}/images/card.png`} />
            <meta name="twitter:card" content="summary_large_image" />
          </>
        ) : null}
        <link rel="icon" href={`${root}icon.svg`} type="image/svg+xml" />
        <link rel="preload" href={`${root}fonts/geist-400.woff2`} as="font" type="font/woff2" crossorigin="" />
        <link rel="stylesheet" href={`${root}site.css`} />
        <script src={`${root}site.js`} defer></script>
        {section ? null : <script src={`${root}widget.js`} data-position="left" defer></script>}
      </head>
      <body class="wide">
        <a class="skip" href="#main">
          Skip to content
        </a>
        <header class="top">
          <div class="page">
            <a class="brand" href={root}>
              <Mark size={16} />
              <span>Frondback</span>
            </a>
            <nav aria-label="Main">
              <a href={`${root}docs/`} aria-current={section === "docs" ? "true" : undefined}>
                Docs
              </a>
              <a href={REPO}>GitHub</a>
            </nav>
          </div>
        </header>
        {children}
        <footer class="foot">
          <div class="page">
            <span>
              Free and open source under <a href={`${REPO}/blob/main/LICENSE`}>AGPL-3.0</a>
            </span>
            <span>
              <a href={`${root}docs/`}>Docs</a> <a href={REPO}>GitHub</a> <a href={`${REPO}/issues`}>Report a problem with Frondback</a>
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
};

const Code = ({ text, wrap }: { text: string; wrap?: boolean }) => (
  <div class="code" data-wrap={wrap ? "" : undefined}>
    <pre>
      <code>{text}</code>
    </pre>
    <button type="button" data-copy={text}>
      Copy
    </button>
  </div>
);

/** A screenshot in the theme the visitor uses. */
const Picture = ({ name, alt, width, height }: { name: string; alt: string; width: number; height: number }) => (
  <picture>
    <source srcset={`images/${name}-dark.webp`} media="(prefers-color-scheme: dark)" />
    <img src={`images/${name}-light.webp`} alt={alt} width={width} height={height} loading="lazy" />
  </picture>
);

const PLACES: { id: string; name: string; text: string; code: string; live: Child }[] = [
  {
    id: "own",
    name: "Your own button",
    text: "Any button in your product can open the form.",
    code: `<button data-frondback-open="bug">Report a problem</button>`,
    live: (
      <button class="button secondary" type="button" data-frondback-open="bug" data-frondback-source="Your own button">
        Report a problem
      </button>
    ),
  },
  {
    id: "inline",
    name: "Inside a page",
    text: "The form sits in the page itself, such as in settings or on a help page.",
    code: `<frondback-form kind="bug" source="Settings"></frondback-form>`,
    live: raw(`<frondback-form kind="bug" source="Settings"></frondback-form>`),
  },
  {
    id: "moment",
    name: "After a moment",
    text: "A short question when someone has finished something. Each person sees it once, and at most one question a day.",
    code: `Frondback.ask({ id: "first-export", title: "How was your first export?" })`,
    live: (
      <button class="button secondary" type="button" data-try="moment">
        Show the question
      </button>
    ),
  },
  {
    id: "error",
    name: "When something breaks",
    text: "Pass the error along. The person says what they were doing, and your agent gets both.",
    code: `Frondback.ask({ id: "export-failed", error })`,
    live: (
      <button class="button secondary" type="button" data-try="error">
        Make something fail
      </button>
    ),
  },
  {
    id: "float",
    name: "A floating button",
    text: "For products with no obvious place. It shows only on the pages that load the script.",
    code: `<script src="https://feedback.example.com/widget.js" data-launcher="button" defer></script>`,
    live: (
      <button class="floating" type="button" data-frondback-open="bug" data-frondback-source="Floating button">
        <Mark size={15} />
        Feedback
      </button>
    ),
  },
];

const Home = ({ address, widgetSize }: Input) => (
  <Shell
    title="Frondback: feedback your agent can fix"
    description="Open-source feedback for your product. People report bugs, your coding agent gets what it needs to fix them. Set up with one prompt, on your own hosting."
    path=""
    address={address}
  >
    <main id="main" class="page home">
      <section class="hero">
        <div>
          <h1>Feedback your agent can fix</h1>
          <p class="lead">
            People report bugs from inside your product. Your coding agent gets the page, the error and a screenshot, and opens a pull request with the fix.
          </p>
        </div>
        <div class="prompt">
          <h2>Paste this into your coding agent</h2>
          <pre>
            <code>{SELF_HOST}</code>
          </pre>
          <div class="actions">
            <button class="button" type="button" data-copy={SELF_HOST}>
              Copy prompt
            </button>
            <a class="button secondary" href="docs/">
              Read the docs
            </a>
          </div>
        </div>
      </section>

      <section aria-labelledby="demo">
        <h2 id="demo" class="big">
          Break this cart, then report it
        </h2>
        <p class="lead">It is the real form, on a pretend shop. Nothing you write leaves this page.</p>
        <div class="demo">
          <div class="try">
          <div class="shop">
            <h3>Your cart</h3>
            <ul>
              <li>
                <span>Climbing rope, 45 m</span>
                <span class="stepper">
                  <button type="button" data-step="-1" aria-label="One rope less">
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                      <path d="M4 8h8" />
                    </svg>
                  </button>
                  <output data-count aria-label="Ropes">
                    1
                  </output>
                  <button type="button" data-step="1" aria-label="One rope more">
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                      <path d="M4 8h8M8 4v8" />
                    </svg>
                  </button>
                </span>
                <span>$189</span>
              </li>
              <li>
                <span>Throw line</span>
                <span></span>
                <span>$24</span>
              </li>
            </ul>
            <p class="total">
              <span>Total</span>
              <output data-total>$213</output>
            </p>
            <button class="button secondary" type="button" data-frondback-open="bug" data-frondback-source="Cart">
              Report a problem
            </button>
          </div>
            <ol data-steps>
              <li aria-current="step">Add a second rope and watch the total</li>
              <li>Report the problem, with a screenshot if you like</li>
              <li>See what your agent gets</li>
            </ol>
          </div>
          <div class="agent">
            <div class="agent-head">
              <h3>What your agent reads</h3>
              <span role="status" data-state>
                An example
              </span>
            </div>
            <pre tabindex={0} role="region" aria-label="The report as your agent gets it">
              <code data-report></code>
            </pre>
            <img data-shot src="images/cart.webp" alt="The screenshot in the report" width={434} height={273} />
            <p>
              Then you say <q>Fix feedback item 12.</q>
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="setup">
        <h2 id="setup" class="big">
          One prompt sets it all up
        </h2>
        <div class="setup">
          <ol>
            <li>
              <h3>It reads your project</h3>
              <p>Your framework, your database, how people sign in, and where they send feedback today.</p>
            </li>
            <li>
              <h3>It asks five things at once</h3>
              <p>The address, who opens the inbox, the host, the database and the email account. Each comes with a suggestion.</p>
            </li>
            <li>
              <h3>It deploys to your account</h3>
              <p>When something needs you, such as a DNS record, it says what to enter and where, and waits.</p>
            </li>
            <li>
              <h3>It adds one button, on a branch</h3>
              <p>In the place that fits, or instead of the feedback tool you have now. You look at it and merge.</p>
            </li>
          </ol>
          <div class="needs">
            <h3>What you need</h3>
            <dl>
              <dt>Database</dt>
              <dd>Postgres 15 or newer</dd>
              <dt>Hosting</dt>
              <dd>Vercel, or a server with Docker</dd>
              <dt>Email</dt>
              <dd>Resend or SMTP</dd>
              <dt>Address</dt>
              <dd>A subdomain, such as feedback.example.com</dd>
            </dl>
            <a href="docs/">Read the setup guide</a>
          </div>
        </div>
      </section>

      <section aria-labelledby="places">
        <h2 id="places" class="big">
          Nothing shows until you place it
        </h2>
        <p class="lead">Feedback should be easy to find when you look for it, and out of the way when you don't. Try each one here. Nothing is sent.</p>
        <div class="group places">
          <fieldset>
            <legend class="visually-hidden">Place</legend>
            {PLACES.map(({ id, name }, index) => (
              <label>
                <input type="radio" name="place" value={id} checked={index === 0} />
                {name}
              </label>
            ))}
          </fieldset>
          {PLACES.map(({ id, text, code, live }) => (
            <div data-place={id}>
              <p>{text}</p>
              <Code text={code} />
              <div class="live">{live}</div>
            </div>
          ))}
        </div>
      </section>

      <section class="pair" aria-label="Board and inbox">
        <div>
          <h2>Bugs stay private, ideas go public</h2>
          <p>Reports land in an inbox only you can open. Ideas go on a board on your own subdomain, where others vote.</p>
          <Picture name="board" alt="The public board of a shop, with ideas sorted by votes" width={800} height={600} />
        </div>
        <div>
          <h2>You approve what people see</h2>
          <p>Your agent labels reports, links the pull request and suggests an answer. Nothing is sent until you say yes.</p>
          <Picture name="inbox" alt="A bug report in the inbox, with a reply the agent suggests and buttons to approve or dismiss it" width={800} height={600} />
        </div>
      </section>

      <section aria-labelledby="questions" class="questions">
        <h2 id="questions" class="big">
          Good to know
        </h2>
        <div class="group">
          <details>
            <summary>What does it cost?</summary>
            <p>Frondback is free. You pay for your own hosting, database, email and coding agent, often the ones you already have.</p>
          </details>
          <details>
            <summary>Does the license affect my product?</summary>
            <p>
              Not by adding the form. The AGPL covers Frondback itself. If you change Frondback and let others use your version, you share those changes.
            </p>
          </details>
          <details>
            <summary>Which coding agents can set it up?</summary>
            <p>Any that can read a web page and run commands. The instructions are plain Markdown, so you can also follow them yourself.</p>
          </details>
          <details>
            <summary>What does it add to my pages?</summary>
            <p>One script of about {widgetSize} kB before compression. The screenshot tool loads only when someone uses it.</p>
          </details>
          <details>
            <summary>What gets sent with a report?</summary>
            <p>
              The page address, the browser, recent console errors and a screenshot if the person adds one. Typed fields are covered, and people can read the whole list before they
              send. <a href="docs/privacy/">Read about privacy</a>
            </p>
          </details>
        </div>
      </section>
    </main>
  </Shell>
);

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Links between docs lead to pages here. Links to other files lead to GitHub. */
function docLink(href: string, from: string) {
  if (/^(https?:|#)/.test(href)) return href;
  const [file = "", hash] = href.split("#");
  const anchor = hash ? `#${hash}` : "";
  if (file.startsWith("../")) return `${REPO}/blob/main/${file.slice(3)}${anchor}`;
  if (!DOCS.some(([name]) => name === file)) throw new Error(`docs/${from} links to ${href}, which isn't in the menu`);
  return "../".repeat(docPath(from).split("/").length - 1) + docPath(file) + anchor;
}

function Doc({ file, name, source, address }: { file: string; name: string; source: string; address: string }) {
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }: Tokens.Heading) {
        return `<h${depth} id="${slug(text)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      code({ text, lang }: Tokens.Code) {
        return String(<Code text={text} wrap={lang === "text"} />);
      },
      link({ href, tokens }: Tokens.Link) {
        return `<a href="${escape(docLink(href, file))}">${this.parser.parseInline(tokens)}</a>`;
      },
    },
    hooks: {
      postprocess: (html) => html.replaceAll("<table>", '<div class="table" tabindex="0" role="region" aria-label="Table"><table>').replaceAll("</table>", "</table></div>"),
    },
  });
  const intro = marked.lexer(source).find((token): token is Tokens.Paragraph => token.type === "paragraph")!.text;
  const root = "../".repeat(docPath(file).split("/").length - 1);
  const next = DOCS[DOCS.findIndex(([each]) => each === file) + 1];
  return (
    <Shell title={`${name} | Frondback docs`} description={intro} path={docPath(file)} address={address} section="docs">
      <div class="page docs">
        <nav aria-label="Docs">
          {DOCS.map(([each, label]) => (
            <a href={root + docPath(each)} aria-current={each === file ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <main id="main">
          <article>{raw(marked.parse(source) as string)}</article>
          <p class="after">
            {next ? <a href={root + docPath(next[0])}>Next: {next[1]}</a> : <span></span>}
            <a href={`${REPO}/blob/main/docs/${file}`}>Edit this page on GitHub</a>
          </p>
        </main>
      </div>
    </Shell>
  );
}

const html = (view: unknown) => `<!doctype html>${String(view)}`;

/** Every generated file by path. */
export function pages(input: Input): Record<string, string> {
  const missing = Object.keys(input.docs).filter((file) => !DOCS.some(([name]) => name === file));
  if (missing.length) throw new Error(`Add ${missing.join(", ")} to the menu in site/pages.tsx`);
  return {
    "index.html": html(<Home {...input} />),
    "icon.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><style>path{fill:#0b0d0c}.b{fill:#1f9c42}@media(prefers-color-scheme:dark){path{fill:#f2f3f2}.b{fill:#49d063}}</style><path d="${STEM}"/><path class="b" d="${RETURN}"/></svg>`,
    ...Object.fromEntries(DOCS.map(([file, name]) => [`${docPath(file)}index.html`, html(<Doc file={file} name={name} source={input.docs[file]!} address={input.address} />)])),
  };
}
