import type { AuthorizeAsk, ConnectedApp } from "../oauth.ts";
import { Layout, Notice, When, type Page } from "./shared.tsx";

export type ProjectForm = { name: string; sites: string; owners: string; customDomain?: string };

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

const MCP_CLIENTS = [
  ["claude", "Claude"],
  ["chatgpt", "ChatGPT"],
  ["vscode", "GitHub Copilot / VS Code"],
  ["cursor", "Cursor"],
  ["antigravity", "Antigravity"],
  ["bearer", "API key (headless)"],
] as const;

export function OAuthConsentPage({
  page,
  ask,
  host,
  local,
  csrf,
}: {
  page: Page;
  ask: AuthorizeAsk;
  host: string;
  local: boolean;
  csrf: string;
}) {
  const who = local ? `an app on your computer (${host})` : host;
  return (
    <Layout page={page} title={`Connect app | ${page.config.name} feedback`}>
      <div class="narrow stack">
        <div>
          <h1>Let {who} work this inbox?</h1>
          <p class="lead">
            {ask.clientName ? `It calls itself "${ask.clientName}". ` : ""}
            It can read feedback items, console errors and masked screenshots, add labels, pull request links and private notes, and suggest replies or status changes. Nothing reaches your users until you approve it.
          </p>
        </div>
        <Notice>
          {local
            ? "Allow this only if you just started connecting from an app on this computer."
            : `Allow this only if you just pressed Connect on ${host}.`}{" "}
          If someone sent you this link, press Cancel.
        </Notice>
        <form class="actions" method="post" action="/oauth/authorize" data-redirect="1">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="client_id" value={ask.clientId} />
          <input type="hidden" name="redirect_uri" value={ask.redirectUri} />
          <input type="hidden" name="code_challenge" value={ask.codeChallenge} />
          <input type="hidden" name="code_challenge_method" value="S256" />
          <input type="hidden" name="response_type" value="code" />
          {ask.state !== undefined ? <input type="hidden" name="state" value={ask.state} /> : null}
          <button class="button" type="submit" name="decision" value="allow">
            Allow access
          </button>
          <button class="button secondary" type="submit" name="decision" value="deny">
            Cancel
          </button>
        </form>
        <p class="hint">
          Signed in as {page.viewer?.email}. You can revoke access anytime under Settings, AI &amp; MCP.
        </p>
      </div>
    </Layout>
  );
}

export type BillingView = {
  plan: string;
  status: string;
  hasCustomer: boolean;
  hasTeam: boolean;
};

export function SettingsPage({
  page,
  hosted,
  code,
  form,
  customDomain,
  allowCustomDomain,
  webhookUrl,
  webhookSigningSecret,
  allowWebhooks = true,
  connectedApps = [],
  billing,
  notice,
  error,
}: {
  page: Page;
  hosted: boolean;
  code?: string;
  form?: ProjectForm;
  customDomain?: string | null;
  allowCustomDomain?: boolean;
  webhookUrl?: string | null;
  webhookSigningSecret?: string;
  allowWebhooks?: boolean;
  connectedApps?: ConnectedApp[];
  billing?: BillingView;
  notice?: string;
  error?: string;
}) {
  const { config } = page;
  const mcpUrl = `${config.url}/api/mcp`;
  const cursorDeeplink = `cursor://anysphere.cursor-deeplink/mcp/install?name=frondback&config=${encodeURIComponent(
    Buffer.from(JSON.stringify({ url: mcpUrl })).toString("base64"),
  )}`;
  const prompt = `Add Frondback to this product. Read ${config.url}/connect.md and follow it.${code ? ` The setup code is ${code}. It works once, for an hour.` : ""}`;
  const values = form ?? {
    name: config.name,
    sites: config.siteOrigins.join("\n"),
    owners: config.ownerEmails.join("\n"),
    customDomain: customDomain ?? "",
  };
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
            <div class="stack">
              <p>Paste this into your coding agent, in your product's project.</p>
              <Snippet code={prompt} />
              {!hosted && !code && (config.identityKey || config.agentKey) ? (
                <form method="post" action="/settings/code">
                  <button class="button secondary" type="submit">
                    Include a one-time setup code
                  </button>
                </form>
              ) : null}
            </div>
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

        <section aria-labelledby="mcp">
          <h2 id="mcp">AI &amp; MCP</h2>
          <p>
            Connect Claude, ChatGPT, GitHub Copilot, Cursor or Antigravity directly to your feedback inbox. OAuth 2.1 signs you in automatically, and every reply or status change still waits for your approval.
          </p>
          <div class="stack">
            <div class="group clients">
              <fieldset>
                <legend class="visually-hidden">MCP client</legend>
                {MCP_CLIENTS.map(([value, label], index) => (
                  <label>
                    <input type="radio" name="mcp_client" value={value} checked={!index} />
                    {label}
                  </label>
                ))}
              </fieldset>
              <div data-client="claude">
                <p>In Claude Web or Claude Desktop, open Settings, Connectors, Add custom connector and paste your MCP server URL.</p>
                <Snippet code={mcpUrl} />
                <p>Or add it to Claude Code from your terminal:</p>
                <Snippet code={`claude mcp add --transport http frondback ${mcpUrl}`} />
              </div>
              <div data-client="chatgpt">
                <p>In ChatGPT, open Settings, Apps &amp; Connectors, Add MCP Server and paste this URL. OAuth 2.1 + PKCE is discovered automatically.</p>
                <Snippet code={mcpUrl} />
              </div>
              <div data-client="vscode">
                <p>Add this to .vscode/mcp.json in your project for GitHub Copilot and VS Code Agent Mode:</p>
                <Snippet
                  code={JSON.stringify(
                    { servers: { frondback: { type: "http", url: mcpUrl } } },
                    null,
                    2,
                  )}
                />
              </div>
              <div data-client="cursor">
                <p>Install in one click, or add this to .cursor/mcp.json in your repository:</p>
                <a class="button secondary" href={cursorDeeplink}>
                  Install in Cursor
                </a>
                <Snippet
                  code={JSON.stringify(
                    { mcpServers: { frondback: { url: mcpUrl } } },
                    null,
                    2,
                  )}
                />
              </div>
              <div data-client="antigravity">
                <p>Add this to mcp_config.json in Antigravity:</p>
                <Snippet
                  code={JSON.stringify(
                    { mcpServers: { frondback: { serverUrl: mcpUrl } } },
                    null,
                    2,
                  )}
                />
              </div>
              <div data-client="bearer">
                <p>For headless CI agents or MCP clients without interactive OAuth, pass FRONDBACK_AGENT_KEY as a Bearer token:</p>
                <Snippet
                  code={JSON.stringify(
                    {
                      mcpServers: {
                        frondback: {
                          url: mcpUrl,
                          headers: { Authorization: "Bearer ${FRONDBACK_AGENT_KEY}" },
                        },
                      },
                    },
                    null,
                    2,
                  )}
                />
                {config.agentKey ? (
                  <button class="button secondary" type="button" data-copy={config.agentKey}>
                    Copy FRONDBACK_AGENT_KEY
                  </button>
                ) : null}
              </div>
            </div>

            {connectedApps.length ? (
              <ul class="group" aria-label="Connected OAuth apps">
                {connectedApps.map((app) => (
                  <li class="app-row">
                    <div>
                      <strong>{app.name || app.host}</strong>
                      <div class="meta">
                        <span>{app.local ? `Local app (${app.host})` : app.host}</span>
                        <span>Authorized by {app.owner_email}</span>
                        <span>
                          Connected <When date={app.created_at} />
                        </span>
                        {app.last_used_at ? (
                          <span>
                            Last used <When date={app.last_used_at} />
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <form method="post" action={`/settings/apps/${app.id}/revoke`}>
                      <button class="button danger" type="submit">
                        Revoke
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </section>

        {billing ? (
          <section aria-labelledby="billing">
            <h2 id="billing">Plan &amp; billing</h2>
            <p>
              Current plan: <strong>{billing.plan === "team" ? "Team" : billing.plan === "pro" ? "Pro" : "Free"}</strong>
              {billing.status && billing.status !== "none" ? ` (${billing.status.replace(/_/g, " ")})` : ""}.
              {billing.plan === "free"
                ? " Upgrade to unlock custom domains, white-label boards and higher monthly volume."
                : " Custom domains and white-label boards are active."}
            </p>
            <div class="actions">
              {billing.plan === "free" ? (
                <form method="post" action="/settings/billing/checkout" data-redirect="1">
                  <input type="hidden" name="plan" value="pro" />
                  <button class="button" type="submit">
                    Upgrade to Pro
                  </button>
                </form>
              ) : null}
              {billing.hasTeam && billing.plan !== "team" ? (
                <form method="post" action="/settings/billing/checkout" data-redirect="1">
                  <input type="hidden" name="plan" value="team" />
                  <button class="button secondary" type="submit">
                    Upgrade to Team
                  </button>
                </form>
              ) : null}
              {billing.hasCustomer ? (
                <form method="post" action="/settings/billing/portal" data-redirect="1">
                  <button class="button secondary" type="submit">
                    Manage subscription
                  </button>
                </form>
              ) : null}
            </div>
          </section>
        ) : null}

        {hosted ? (
          <section aria-labelledby="project">
            <h2 id="project">Project</h2>
            <form class="form" method="post" action="/settings/project">
              <label>
                Name
                <input name="name" required minlength={2} maxlength={40} value={values.name} />
              </label>
              <label>
                <span>
                  Addresses that may send feedback <small>One per line. Wildcards like *-team.vercel.app work too.</small>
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
              {allowCustomDomain ? (
                <label>
                  <span>
                    Custom domain <small>Optional, such as feedback.example.com</small>
                  </span>
                  <input name="custom_domain" maxlength={253} value={values.customDomain ?? ""} placeholder="feedback.example.com" autocomplete="off" />
                </label>
              ) : null}
              <button class="button secondary" type="submit">
                Save project
              </button>
            </form>
          </section>
        ) : null}

        {allowWebhooks ? (
          <section aria-labelledby="webhooks">
            <h2 id="webhooks">Webhooks</h2>
            <p>Posts signed JSON for new items, status changes and agent suggestions. Leave empty to turn off.</p>
            <form class="form" method="post" action="/settings/webhook">
              <label>
                <span>
                  Endpoint URL <small>Must use https://</small>
                </span>
                <input name="webhook_url" type="url" maxlength={500} value={webhookUrl ?? ""} placeholder="https://example.com/webhooks/frondback" autocomplete="off" />
              </label>
              <div class="actions">
                <button class="button secondary" type="submit">
                  Save webhook
                </button>
                {webhookSigningSecret ? (
                  <button class="button secondary" type="button" data-copy={webhookSigningSecret}>
                    Copy signing secret
                  </button>
                ) : null}
              </div>
            </form>
          </section>
        ) : null}

        {config.identityKey || config.agentKey ? (
          <section aria-labelledby="keys">
            <h2 id="keys">Keys</h2>
            <p>Both belong on your server, never in the browser. The identity key signs in your users. The agent key lets your agent read the inbox.</p>
            <div class="actions">
              {config.identityKey ? (
                <button class="button secondary" type="button" data-copy={config.identityKey}>
                  Copy identity key
                </button>
              ) : null}
              {config.agentKey ? (
                <button class="button secondary" type="button" data-copy={config.agentKey}>
                  Copy agent key
                </button>
              ) : null}
            </div>
            {hosted ? (
              <form class="actions" method="post" action="/settings/keys">
                <details>
                  <summary>Replace both keys</summary>
                  <p class="hint">Sign-in from your product and your agent stop working until you add the new keys.</p>
                  <button class="button danger" type="submit">
                    Replace keys now
                  </button>
                </details>
              </form>
            ) : null}
          </section>
        ) : null}

        {hosted ? (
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
        ) : null}
      </div>
    </Layout>
  );
}
