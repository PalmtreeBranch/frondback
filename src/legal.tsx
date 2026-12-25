import type { Hono } from "hono";
import type { OperatorConfig, Server } from "./config.ts";
import { render, type Env } from "./http.ts";
import { Frame } from "./views/home.tsx";

function operatorSummary(op: OperatorConfig) {
  const parts = [op.name];
  if (op.orgNumber) parts.push(`Org. no. ${op.orgNumber}`);
  if (op.address) parts.push(op.address);
  if (op.country) parts.push(op.country);
  return parts.join(", ");
}

export function TermsPage({ server, operator }: { server: Server; operator: OperatorConfig }) {
  const jurisdiction = operator.country ?? "Sweden";
  return (
    <Frame server={server} title={`Terms of Service | Frondback`} description={`Terms of Service for Frondback operated by ${operator.name}.`} indexable>
      <article class="column stack">
        <div>
          <h1>Terms of Service</h1>
          <p class="lead">
            These Terms govern your use of the hosted Frondback feedback service at {server.url}, operated by {operatorSummary(operator)}.
          </p>
        </div>

        <section class="stack">
          <h2>1. Service and open-source software</h2>
          <p class="prose">
            Frondback provides hosted feedback boards, private bug inboxes, embeddable feedback forms, webhooks, and Model Context Protocol (MCP) endpoints for software teams. The underlying software is open source under the AGPL-3.0 license ({server.sourceUrl}); you may migrate to self-hosting or export your project data in CSV and JSON formats at any time.
          </p>
        </section>

        <section class="stack">
          <h2>2. Accounts and ownership of customer data</h2>
          <p class="prose">
            You retain full ownership of all feedback items, ideas, votes, screenshots, replies, and notes collected in your project. Project owners authenticate via verified email sign-in links and are responsible for keeping owner email lists and API keys confidential.
          </p>
        </section>

        <section class="stack">
          <h2>3. Acceptable use</h2>
          <p class="prose">
            You may not use the service for unlawful activity, phishing, malware distribution, unsolicited bulk email abuse, or attempts to probe or disrupt other tenants. Automated quotas protect service stability for all customers.
          </p>
        </section>

        <section class="stack">
          <h2>4. Paid plans and cancellation</h2>
          <p class="prose">
            Paid subscriptions renew automatically each billing period through Stripe until canceled from your project settings. You may cancel at any time; plan entitlements remain active through the end of the paid period, after which the project returns to the Free tier without deleting your data.
          </p>
        </section>

        <section class="stack">
          <h2>5. Termination and deletion</h2>
          <p class="prose">
            You may permanently delete your project and all associated records at any time from Settings. Deletion cascades immediately across feedback items, people, votes, OAuth grants, and stored screenshots.
          </p>
        </section>

        <section class="stack">
          <h2>6. Liability and governing law</h2>
          <p class="prose">
            To the maximum extent permitted by law, total aggregate liability of {operator.name} is limited to the subscription fees paid by you in the twelve (12) months preceding the claim. These Terms are governed by the laws of {jurisdiction}. Questions may be sent to <a href={`mailto:${operator.email}`}>{operator.email}</a>.
          </p>
        </section>
      </article>
    </Frame>
  );
}

export function PrivacyPage({ server, operator }: { server: Server; operator: OperatorConfig }) {
  const region = operator.dataRegion ?? "European Union (eu-north-1, Stockholm)";
  return (
    <Frame server={server} title={`Privacy Policy | Frondback`} description={`Privacy Policy for Frondback operated by ${operator.name}.`} indexable>
      <article class="column stack">
        <div>
          <h1>Privacy Policy</h1>
          <p class="lead">
            How {operatorSummary(operator)} processes personal data when operating {server.url}.
          </p>
        </div>

        <section class="stack">
          <h2>1. Controller and processor roles</h2>
          <p class="prose">
            {operator.name} acts as Data Controller for account, authentication, and billing records of project owners who create or administer a Frondback project. For feedback reports, ideas, votes, and screenshots submitted by end users of a customer's product, the customer is the Data Controller and {operator.name} acts as Data Processor under our <a href={`${server.url}/dpa`}>Data Processing Addendum</a>.
          </p>
        </section>

        <section class="stack">
          <h2>2. Data we collect and privacy by design</h2>
          <p class="prose">
            Frondback collects no advertising identifiers, sets no tracking cookies, and runs no third-party analytics scripts. Session cookies are strictly necessary HTTP-only credentials for signed-in users. Bug screenshots automatically mask typed form inputs and redact secret tokens before upload, and OAuth/sign-in tokens are stored only as SHA-256 hashes.
          </p>
        </section>

        <section class="stack">
          <h2>3. Hosting region and retention</h2>
          <p class="prose">
            Primary database and object storage are hosted in {region}. Unconfirmed public ideas expire automatically after 48 hours. Active project data is retained until deleted by the project owner.
          </p>
        </section>

        <section class="stack">
          <h2>4. Your rights under GDPR</h2>
          <p class="prose">
            You have the right to access, rectify, export, or erase your personal data. Project owners can erase all submissions and votes of a person in one click from the inbox, or delete an entire project from Settings. For controller inquiries, contact <a href={`mailto:${operator.email}`}>{operator.email}</a>.
          </p>
        </section>
      </article>
    </Frame>
  );
}

export function DpaPage({ server, operator }: { server: Server; operator: OperatorConfig }) {
  const region = operator.dataRegion ?? "European Union (eu-north-1, Stockholm)";
  return (
    <Frame server={server} title={`Data Processing Addendum | Frondback`} description={`GDPR Article 28 Data Processing Addendum for Frondback operated by ${operator.name}.`} indexable>
      <article class="column stack">
        <div>
          <h1>Data Processing Addendum (DPA)</h1>
          <p class="lead">
            This Data Processing Addendum forms part of the <a href={`${server.url}/terms`}>Terms of Service</a> between the Customer (Controller) and {operatorSummary(operator)} (Processor) pursuant to Article 28 of the GDPR.
          </p>
        </div>

        <section class="stack">
          <h2>1. Subject matter, nature, and duration</h2>
          <p class="prose">
            Processor hosts and processes product feedback items, public feature votes, masked diagnostic screenshots, and transactional reply emails solely on documented instructions from Controller for the duration of the hosted project.
          </p>
        </section>

        <section class="stack">
          <h2>2. Categories of data subjects and personal data</h2>
          <p class="prose">
            Data subjects are end users and visitors of Controller's software products. Processed data includes optional reporter email addresses and display names, user-written feedback text, page URLs, browser viewport metadata, recent error logs, and masked UI screenshots.
          </p>
        </section>

        <section class="stack">
          <h2>3. Technical and organizational security measures</h2>
          <p class="prose">
            Processor enforces TLS encryption in transit, PostgreSQL schema isolation with Row Level Security enabled, constant-time HMAC webhook and token verification, SHA-256 hashing of all stored credentials, client- and server-side token redaction, and DOM-level input masking prior to screenshot capture. Primary data storage is located in {region}.
          </p>
        </section>

        <section class="stack">
          <h2>4. Subprocessors, audits, and deletion</h2>
          <p class="prose">
            Processor uses vetted infrastructure subprocessors for serverless compute, managed PostgreSQL and object storage ({region}), transactional email delivery, and subscription billing (Stripe). Upon deletion of a person or project by Controller, Processor permanently deletes the corresponding records and stored screenshots. Data protection inquiries may be sent to <a href={`mailto:${operator.email}`}>{operator.email}</a>.
          </p>
        </section>
      </article>
    </Frame>
  );
}

export function mountLegalPages(app: Hono<Env>, server: Server) {
  const operator = server.operator;
  if (!server.hosted || !operator) return;
  app.get("/terms", (c) => render(c, <TermsPage server={server} operator={operator} />));
  app.get("/privacy", (c) => render(c, <PrivacyPage server={server} operator={operator} />));
  app.get("/dpa", (c) => render(c, <DpaPage server={server} operator={operator} />));
}
