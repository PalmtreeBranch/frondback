import { Layout, Notice, type Page } from "./shared.tsx";

export type ProjectForm = { name: string; sites: string; owners: string };

const Snippet = ({ code }: { code: string }) => (
  <div class="copy">
    <pre>
      <code>{code}</code>
    </pre>
    <button class="button secondary" type="button" data-copy={code}>
      Copy
    </button>
  </div>
);

const PLACES = [
  ["own", "Your own button"],
  ["inline", "Inside a page"],
  ["error", "When something breaks"],
  ["moment", "After a moment"],
  ["float", "A floating button"],
] as const;

export function SettingsPage({ page, hosted, code, form, notice, error }: { page: Page; hosted: boolean; code?: string; form?: ProjectForm; notice?: string; error?: string }) {
  const { config } = page;
  const prompt = `Add Frondback to this product. Read ${config.url}/connect.md and follow it.${code ? ` The setup code is ${code}. It works once, for an hour.` : ""}`;
  const values = form ?? { name: config.name, sites: config.siteOrigins.join("\n"), owners: config.ownerEmails.join("\n") };
  return (
    <Layout
      page={page}
      section="settings"
      title={`Settings | ${config.name} feedback`}
      scripts={<script src="/widget.js" defer></script>}
    >
      <div class="settings">
        <h1>Settings</h1>
        {notice ? <Notice>{notice}</Notice> : null}
        {error ? <Notice tone="error">{error}</Notice> : null}

        <section aria-labelledby="connect">
          <h2 id="connect">Add it to {config.name}</h2>
          {hosted && !code ? (
            <>
              <p>Your coding agent does it. The prompt holds a one-time code that puts your keys straight into your project, so you never paste them in a chat.</p>
              <form method="post" action="/settings/code">
                <button class="button" type="submit">
                  Make the prompt
                </button>
              </form>
            </>
          ) : (
            <>
              <p>Paste this into your coding agent, in your product's project.</p>
              <Snippet code={prompt} />
            </>
          )}
        </section>

        <section aria-labelledby="places">
          <h2 id="places">Where it shows</h2>
          <p>Nothing shows until you place it, and one good place is often enough. The examples are live, so what you send lands in your inbox.</p>
          <div class="group places">
            <fieldset>
              <legend class="visually-hidden">Placement</legend>
              {PLACES.map(([value, label], index) => (
                <label>
                  <input type="radio" name="place" value={value} checked={!index} />
                  {label}
                </label>
              ))}
            </fieldset>
            <div data-place="float">
              <p>A small button in the corner of the pages that load the script. Set data-launcher to "icon" for only the mark.</p>
              <Snippet code={`<script src="${config.url}/widget.js" data-launcher="button" defer></script>`} />
              <button class="button secondary" type="button" data-try="float">
                Open it here
              </button>
            </div>
            <div data-place="inline">
              <p>The form itself, in your settings, profile or help page. Set kind to "bug", "idea" or "comment", or leave it out to let people choose.</p>
              <Snippet code={`<frondback-form kind="idea" source="Settings"></frondback-form>`} />
              <frondback-form kind="idea" source="Frondback settings"></frondback-form>
            </div>
            <div data-place="own">
              <p>Any button or link in your product can open it. No JavaScript needed.</p>
              <Snippet code={`<button data-frondback-open="bug" data-frondback-source="Invoice page">\n  Report a problem\n</button>`} />
              <button class="button secondary" type="button" data-frondback-open="bug" data-frondback-source="Frondback settings">
                Report a problem
              </button>
            </div>
            <div data-place="moment">
              <p>A short question after something happened, such as a finished export. Each one shows once per person.</p>
              <Snippet code={`window.Frondback?.ask({\n  id: "first-export",\n  title: "How was your first export?",\n  text: "One sentence is enough."\n});`} />
              <button class="button secondary" type="button" data-try="moment">
                Show the question
              </button>
            </div>
            <div data-place="error">
              <p>Pass the error along where you catch it. Add data-ask-on-error to the script to also ask after errors you didn't catch.</p>
              <Snippet code={`window.Frondback?.ask({\n  id: "export-failed",\n  error,\n  details: { invoice: "2041" }\n});`} />
              <button class="button secondary" type="button" data-try="error">
                Show an example
              </button>
            </div>
          </div>
        </section>

        {hosted ? (
          <>
            <section aria-labelledby="project">
              <h2 id="project">Project</h2>
              <form class="form" method="post" action="/settings/project">
                <label>
                  Name
                  <input name="name" required minlength={2} maxlength={40} value={values.name} />
                </label>
                <label>
                  <span>
                    Addresses that may send feedback <small>One per line</small>
                  </span>
                  <textarea name="sites" rows={3} required>
                    {values.sites}
                  </textarea>
                </label>
                <label>
                  <span>
                    Who may open the inbox <small>One email per line. They get new feedback by email once they have signed in here.</small>
                  </span>
                  <textarea name="owners" rows={3} required>
                    {values.owners}
                  </textarea>
                </label>
                <button class="button secondary" type="submit">
                  Save project
                </button>
              </form>
            </section>
            <section aria-labelledby="keys">
              <h2 id="keys">Keys</h2>
              <p>Both belong on your server, never in the browser. The identity key signs in your users. The agent key lets your agent read the inbox.</p>
              <div class="actions">
                <button class="button secondary" type="button" data-copy={config.identityKey ?? ""}>
                  Copy identity key
                </button>
                <button class="button secondary" type="button" data-copy={config.agentKey ?? ""}>
                  Copy agent key
                </button>
              </div>
              <form class="actions" method="post" action="/settings/keys">
                <details>
                  <summary>Replace both keys</summary>
                  <p class="hint">Sign-in from your product and your agent stop working until you add the new keys.</p>
                  <button class="button danger" type="submit">
                    Replace keys now
                  </button>
                </details>
              </form>
            </section>
            <section aria-labelledby="delete">
              <h2 id="delete">Delete project</h2>
              <p>This deletes the board, the inbox and everything people sent. It can't be undone.</p>
              <form class="form" method="post" action="/settings/delete">
                <label>
                  Type {config.name} to confirm
                  <input name="confirm" required autocomplete="off" />
                </label>
                <button class="button danger" type="submit">
                  Delete project
                </button>
              </form>
            </section>
          </>
        ) : null}
      </div>
    </Layout>
  );
}
