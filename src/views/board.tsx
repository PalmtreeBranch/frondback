import type { Message, PublicIdea, Status } from "../store.ts";
import { Chevron, Layout, Notice, Paragraphs, statusLabel, When, type Page } from "./shared.tsx";

const TABS: Status[] = ["open", "planned", "in_progress", "done"];

const Vote = ({ idea, back }: { idea: PublicIdea; back: string }) => (
  <form class="vote" method="post" action={`/ideas/${idea.number}/vote`} data-title={idea.title}>
    <input type="hidden" name="back" value={back} />
    <button
      type="submit"
      aria-pressed={idea.voted ? "true" : "false"}
      aria-label={`${idea.voted ? "Remove your vote from" : "Vote for"} ${idea.title}. ${idea.votes} ${idea.votes === 1 ? "vote" : "votes"}`}
    >
      <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true">
        <path d="M1 7l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span>{idea.votes}</span>
    </button>
  </form>
);

const Byline = ({ idea }: { idea: PublicIdea }) => (
  <p class="meta">
    {idea.public_name ? <span>{idea.public_name}</span> : null}
    <When date={idea.created_at} />
  </p>
);

export function BoardPage(props: {
  page: Page;
  ideas: PublicIdea[];
  counts: Record<Status, number>;
  status: Status;
  sort: "top" | "new";
  pageNumber: number;
  hasMore: boolean;
  notice?: string;
}) {
  const { page, ideas, counts, status, sort, pageNumber, hasMore } = props;
  const { name } = page.config;
  const href = (next: Partial<{ status: Status; sort: string; page: number }>) => {
    const query = new URLSearchParams();
    const merged = { status, sort, page: 1, ...next };
    if (merged.status !== "open") query.set("status", merged.status);
    if (merged.sort !== "top") query.set("sort", merged.sort);
    if (merged.page > 1) query.set("page", String(merged.page));
    const text = query.toString();
    return text ? `/?${text}` : "/";
  };
  const tabs = counts.declined ? [...TABS, "declined" as const] : TABS;

  return (
    <Layout
      page={page}
      section="board"
      indexable
      title={`${name} feedback`}
      description={`Ideas for ${name}. Vote on what matters to you or add your own.`}
    >
      <div class="stack">
      <div class="heading">
        <div>
          <div>
            <h1>What should {name} do next?</h1>
            <p class="lead">Vote for the ideas you want, or add one that is missing.</p>
          </div>
        </div>
        <a class="button" href="/new">
          Share an idea
        </a>
      </div>
      {props.notice ? <Notice>{props.notice}</Notice> : null}
      <div class="bar">
        <nav aria-label="Status" class="segments">
          {tabs.map((tab) => (
            <a href={href({ status: tab })} aria-current={tab === status ? "page" : undefined}>
              {statusLabel(tab, "idea")} {counts[tab] ? <span class="count">{counts[tab]}</span> : null}
            </a>
          ))}
        </nav>
        <nav aria-label="Sort" class="quiet">
          <a href={href({ sort: "top" })} aria-current={sort === "top" ? "true" : undefined}>
            Most votes
          </a>
          <a href={href({ sort: "new" })} aria-current={sort === "new" ? "true" : undefined}>
            Newest
          </a>
        </nav>
      </div>
      {ideas.length ? (
        <ol class="group">
          {ideas.map((idea) => (
            <li class="idea" id={`idea-${idea.number}`}>
              <Vote idea={idea} back={`${href({ page: pageNumber })}#idea-${idea.number}`} />
              <div>
                <h2>
                  <a href={`/ideas/${idea.number}`}>{idea.title}</a>
                </h2>
                {idea.body ? <p class="excerpt">{idea.body}</p> : null}
                <Byline idea={idea} />
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <div class="group"><div class="empty">
          <h2>{status === "open" ? "No ideas yet" : `Nothing here is ${statusLabel(status, "idea").toLowerCase()} yet`}</h2>
          <p>
            {status === "open"
              ? `Yours can be the first. The ${name} team reads every one.`
              : "Ideas move here when their status changes."}
          </p>
          <a class="button secondary" href={status === "open" ? "/new" : "/"}>
            {status === "open" ? "Share an idea" : "See open ideas"}
          </a>
        </div></div>
      )}
      {pageNumber > 1 || hasMore ? (
        <nav class="pager" aria-label="Pages">
          {pageNumber > 1 ? <a href={href({ page: pageNumber - 1 })}>Previous</a> : <span></span>}
          {hasMore ? <a href={href({ page: pageNumber + 1 })}>Next</a> : null}
        </nav>
      ) : null}
      </div>
    </Layout>
  );
}

export function IdeaPage({ page, idea, notice }: { page: Page; idea: PublicIdea & { replies: Message[] }; notice?: string }) {
  return (
    <Layout page={page} section="board" indexable title={`${idea.title} | ${page.config.name} feedback`} description={idea.body.slice(0, 160) || idea.title}>
      <div class="stack">
        {notice ? <Notice>{notice}</Notice> : null}
        <article class="stack">
          <a class="back" href="/">
            <Chevron /> All ideas
          </a>
          <div class="title">
            <div>
              <span class="status" data-status={idea.status}>
                {statusLabel(idea.status, "idea")}
              </span>
              <h1>{idea.title}</h1>
              <Byline idea={idea} />
            </div>
            <Vote idea={idea} back={`/ideas/${idea.number}`} />
          </div>
          {idea.body ? (
            <div>
              <Paragraphs text={idea.body} />
            </div>
          ) : null}
        </article>
        {idea.replies.length ? (
          <section class="group" aria-label="Replies">
            {idea.replies.map((reply) => (
              <div class="entry pad">
                <p class="meta">
                  <strong>{page.config.name}</strong>
                  <When date={reply.created_at} />
                </p>
                <Paragraphs text={reply.body} />
              </div>
            ))}
          </section>
        ) : null}
      </div>
    </Layout>
  );
}

export type IdeaForm = { title: string; body: string; email: string; name: string };

export function NewIdeaPage({ page, form, error }: { page: Page; form: IdeaForm; error?: string }) {
  return (
    <Layout page={page} section="board" title={`Share an idea | ${page.config.name} feedback`}>
      <div class="narrow stack">
        <div>
          <h1>Share an idea</h1>
          <p class="lead">This is posted on the public board. Leave out anything private.</p>
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <form method="post" action="/ideas" class="form">
          <label>
            What would you like?
            <input name="title" required minlength={3} maxlength={140} value={form.title} autocomplete="off" />
          </label>
          <label>
            <span>
              How would it help you? <small>Optional</small>
            </span>
            <textarea name="body" rows={6} maxlength={5000}>
              {form.body}
            </textarea>
          </label>
          <label>
            <span>
              Name to show <small>Optional</small>
            </span>
            <input name="name" maxlength={60} value={form.name} autocomplete="nickname" />
          </label>
          {page.viewer ? null : (
            <label>
              <span>
                Your email <small>Never shown. We send a link to confirm the post.</small>
              </span>
              <input name="email" type="email" required maxlength={254} value={form.email} autocomplete="email" />
            </label>
          )}
          <label class="trap" aria-hidden="true">
            Leave this empty
            <input name="website" tabindex={-1} autocomplete="off" />
          </label>
          <button class="button" type="submit">
            Post idea
          </button>
        </form>
      </div>
    </Layout>
  );
}

export function SignInPage({ page, email, next, error }: { page: Page; email: string; next: string; error?: string }) {
  return (
    <Layout page={page} title={`Sign in | ${page.config.name} feedback`}>
      <div class="narrow stack">
        <div>
          <h1>Sign in</h1>
          <p class="lead">We email you a link. There is no password.</p>
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <form method="post" action="/sign-in" class="form">
          <input type="hidden" name="next" value={next} />
          <label>
            Your email
            <input name="email" type="email" required maxlength={254} value={email} autocomplete="email" />
          </label>
          <button class="button" type="submit">
            Email me a link
          </button>
        </form>
      </div>
    </Layout>
  );
}

export function LinkPage({ page, token, publish }: { page: Page; token: string; publish: boolean }) {
  return (
    <Layout page={page} title={`${publish ? "Post your idea" : "Sign in"} | ${page.config.name} feedback`}>
      <div class="narrow stack">
        <div>
          <h1>{publish ? "Post your idea" : "Finish signing in"}</h1>
          <p class="lead">{publish ? "This puts it on the public board and signs you in." : "This signs you in on this device."}</p>
        </div>
        <form method="post" action="/link" class="form">
          <input type="hidden" name="token" value={token} />
          <button class="button" type="submit">
            {publish ? "Post idea" : "Sign in"}
          </button>
        </form>
      </div>
    </Layout>
  );
}

export function MessagePage({ page, title, body, action }: { page: Page; title: string; body: string; action?: { href: string; label: string } }) {
  return (
    <Layout page={page} title={`${title} | ${page.config.name} feedback`}>
      <div class="narrow stack">
        <div>
          <h1>{title}</h1>
          <p class="lead">{body}</p>
        </div>
        {action ? (
          <a class="button" href={action.href}>
            {action.label}
          </a>
        ) : null}
      </div>
    </Layout>
  );
}
