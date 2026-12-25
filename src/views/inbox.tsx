import type { Item, Kind, MergedDuplicate, Message, Status } from "../store.ts";
import { KINDS, STATUSES } from "../store.ts";
import { Chevron, kindLabel, Layout, Notice, Paragraphs, statusLabel, When, type Page } from "./shared.tsx";

const who = (item: Pick<Item, "name" | "email">) => item.name || item.email || "Anonymous";

export type InboxView = "active" | "proposals" | "closed";

export function InboxPage(props: {
  page: Page;
  items: Item[];
  kind?: Kind;
  view: InboxView;
  search: string;
  label?: string;
  labels: string[];
  proposalCount: number;
  pageNumber: number;
  hasMore: boolean;
  notice?: string;
}) {
  const { page, items, kind, view, search, label, labels, proposalCount, pageNumber, hasMore } = props;
  const queryOf = (next: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ kind, view: view === "active" ? undefined : view, label, q: search, ...next })) {
      if (value) query.set(key, value);
    }
    return query.toString();
  };
  const href = (next: Record<string, string | undefined>) => {
    const text = queryOf(next);
    return text ? `/inbox?${text}` : "/inbox";
  };
  const exportHref = (format: "csv" | "json") => {
    const text = queryOf({ page: undefined });
    return text ? `/inbox/export.${format}?${text}` : `/inbox/export.${format}`;
  };
  return (
    <Layout page={page} section="inbox" title={`Inbox | ${page.config.name} feedback`}>
      <h1>Inbox</h1>
      {props.notice ? <Notice>{props.notice}</Notice> : null}
      <div class="bar">
        <nav aria-label="Type" class="segments">
          <a href={href({ kind: undefined })} aria-current={!kind ? "page" : undefined}>
            Everything
          </a>
          {KINDS.map((each) => (
            <a href={href({ kind: each })} aria-current={kind === each ? "page" : undefined}>
              {kindLabel(each)}s
            </a>
          ))}
        </nav>
        <nav aria-label="State" class="quiet">
          <a href={href({ view: undefined })} aria-current={view === "active" ? "true" : undefined}>
            To do
          </a>
          <a href={href({ view: "proposals" })} aria-current={view === "proposals" ? "true" : undefined}>
            Needs your yes{proposalCount ? <> ({proposalCount})</> : null}
          </a>
          <a href={href({ view: "closed" })} aria-current={view === "closed" ? "true" : undefined}>
            Closed
          </a>
        </nav>
        <form class="search" method="get" action="/inbox">
          {kind ? <input type="hidden" name="kind" value={kind} /> : null}
          {view !== "active" ? <input type="hidden" name="view" value={view} /> : null}
          {label ? <input type="hidden" name="label" value={label} /> : null}
          <input name="q" type="search" value={search} aria-label="Search the inbox" placeholder="Search text, email or label" />
          <button class="button secondary" type="submit">
            Search
          </button>
        </form>
      </div>
      {labels.length ? (
        <nav class="labels" aria-label="Labels">
          {labels.map((each) => (
            <a class="tag" href={href({ label: label === each ? undefined : each })} aria-current={label === each ? "true" : undefined}>
              {each}
            </a>
          ))}
        </nav>
      ) : null}
      {items.length ? (
        <ul class="group">
          {items.map((item) => (
            <li>
              <a class="row" href={`/inbox/${item.number}`}>
                <span>
                  <strong>{item.title}</strong>
                  <span class="meta">
                    <span>{kindLabel(item.kind)}</span>
                    <span>{who(item)}</span>
                    <When date={item.created_at} />
                    {item.context.source ? <span>From {item.context.source}</span> : null}
                    {item.kind === "idea" ? <span>{item.votes === 1 ? "1 vote" : `${item.votes} votes`}</span> : null}
                    {!item.confirmed ? <span>Waiting for email confirmation</span> : null}
                    {item.hidden ? <span>Hidden</span> : null}
                    {item.pr_url ? <span>Has a pull request</span> : null}
                    {item.labels.map((each) => (
                      <span class="tag">{each}</span>
                    ))}
                  </span>
                </span>
                {item.proposal ? <span class="flag">Needs your yes</span> : null}
                <span class="status" data-status={item.status}>
                  {statusLabel(item.status, item.kind)}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <div class="group"><div class="empty">
          <h2>
            {search || label
              ? "No matches"
              : view === "proposals"
                ? "Nothing waiting for your yes"
                : view === "closed"
                  ? "Nothing closed yet"
                  : "All clear"}
          </h2>
          <p>
            {search || label
              ? "Try fewer words or clear the label filter."
              : view === "proposals"
                ? "When your coding agent suggests a status, reply or duplicate merge, it shows up here."
                : view === "closed"
                  ? "Finished and declined items end up here."
                  : "New feedback lands here, and you get an email."}
          </p>
          {!search && !label && view === "active" && !kind ? (
            <a class="button secondary" href="/settings">
              Add it to your product
            </a>
          ) : null}
        </div></div>
      )}
      {pageNumber > 1 || hasMore ? (
        <nav class="pager" aria-label="Pages">
          {pageNumber > 1 ? <a href={href({ page: String(pageNumber - 1) })}>Previous</a> : <span></span>}
          {hasMore ? <a href={href({ page: String(pageNumber + 1) })}>Next</a> : null}
        </nav>
      ) : null}
      <div class="exports">
        <a href={exportHref("csv")}>Export CSV</a>
        <a href={exportHref("json")}>Export JSON</a>
      </div>
    </Layout>
  );
}

const Proposal = ({ item }: { item: Item }) => {
  const proposal = item.proposal!;
  return (
    <section class="card pad proposal" aria-labelledby="proposal">
      <h2 id="proposal">Your agent suggests</h2>
      {proposal.reason ? <Paragraphs text={proposal.reason} /> : null}
      <form method="post" action={`/inbox/${item.number}/proposal`} class="form">
        {proposal.duplicate_of ? (
          <p>
            Merge into <a href={`/inbox/${proposal.duplicate_of}`}>#{proposal.duplicate_of}</a>
          </p>
        ) : null}
        {proposal.status ? (
          <p>
            Change status to <strong>{statusLabel(proposal.status, item.kind)}</strong>
          </p>
        ) : null}
        {proposal.reply ? (
          <label>
            {item.kind === "idea" ? "Public reply" : "Reply by email"}
            <textarea name="reply" rows={5} maxlength={5000}>
              {proposal.reply}
            </textarea>
          </label>
        ) : null}
        <div class="actions">
          <button class="button" type="submit" name="action" value="approve">
            Approve
          </button>
          <button class="button secondary" type="submit" name="action" value="dismiss">
            Dismiss
          </button>
        </div>
      </form>
    </section>
  );
};

export function ItemPage({
  page,
  item,
  messages,
  duplicates = [],
  notice,
  error,
}: {
  page: Page;
  item: Item;
  messages: Message[];
  duplicates?: MergedDuplicate[];
  notice?: string;
  error?: string;
}) {
  const action = `/inbox/${item.number}`;
  const { context } = item;
  const canReply = item.kind === "idea" ? item.confirmed && !item.hidden : Boolean(item.email);
  return (
    <Layout page={page} section="inbox" title={`#${item.number} ${item.title}`}>
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      <a class="back" href="/inbox">
        <Chevron /> Inbox
      </a>
      <div class="detail">
        <div class="stack">
          <header class="title">
            <div>
              <p class="meta">
                <span>
                  {kindLabel(item.kind)} #{item.number}
                </span>
                <span>{who(item)}</span>
                {item.verified ? null : <span>Not verified</span>}
                {!item.confirmed ? <span>Waiting for email confirmation</span> : null}
                <When date={item.created_at} />
              </p>
              <h1>{item.title}</h1>
            </div>
          </header>
          {context.question ? <p class="hint">Asked: {context.question}</p> : null}
          {item.merged_number ? (
            <Notice>
              Merged into <a href={`/inbox/${item.merged_number}`}>#{item.merged_number}</a>
            </Notice>
          ) : null}
          {item.body ? (
            <div>
              <Paragraphs text={item.body} />
            </div>
          ) : null}
          {item.has_screenshot ? (
            <a class="shot" href={`${action}/screenshot`}>
              <img src={`${action}/screenshot`} alt="Screenshot sent with this report" />
            </a>
          ) : null}
          {item.proposal ? <Proposal item={item} /> : null}
          {context.logs?.length ? (
            <section>
              <h2>Console errors</h2>
              <ol class="group logs">
                {context.logs.map((line) => (
                  <li>
                    <code>{line.message}</code>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {duplicates.length ? (
            <section>
              <h2>Merged duplicates</h2>
              <ul class="group">
                {duplicates.map((dup) => (
                  <li class="pad">
                    <p class="meta">
                      <a href={`/inbox/${dup.number}`}>
                        <strong>
                          #{dup.number} {dup.title}
                        </strong>
                      </a>
                      <span>{who(dup)}</span>
                      <When date={dup.created_at} />
                      {dup.has_screenshot ? <span>Has screenshot</span> : null}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {messages.length ? (
            <section>
              <h2>History</h2>
              <div class="group">
              {messages.map((message) => (
                <div class="entry pad">
                  <p class="meta">
                    <strong>{message.kind === "reply" ? "Reply" : message.author === "agent" ? "Note from your agent" : "Private note"}</strong>
                    <When date={message.created_at} />
                  </p>
                  <Paragraphs text={message.body} />
                </div>
              ))}
              </div>
            </section>
          ) : null}
          <section>
            <h2>{canReply ? "Reply" : "Private note"}</h2>
            <form method="post" action={`${action}/message`} class="form">
              <label>
                <span class="hint">
                  {!canReply
                    ? item.kind === "idea"
                      ? "This idea isn't on the board, so this stays private."
                      : "There is no email address to reply to, so this stays private."
                    : item.kind === "idea"
                      ? "A reply shows on the public board and is emailed to the person who posted."
                      : "A reply is emailed to the person who wrote this."}
                </span>
                <textarea name="body" rows={4} required maxlength={5000} aria-label="Message"></textarea>
              </label>
              <div class="actions">
                {canReply ? (
                  <button class="button" type="submit" name="kind" value="reply">
                    Send reply
                  </button>
                ) : null}
                <button class={canReply ? "button secondary" : "button"} type="submit" name="kind" value="note">
                  Save private note
                </button>
              </div>
            </form>
          </section>
        </div>
        <aside class="group">
          <form method="post" action={`${action}/status`} class="form pad">
            <label>
              Status
              <select name="status">
                {STATUSES.map((status: Status) => (
                  <option value={status} selected={status === item.status}>
                    {statusLabel(status, item.kind)}
                  </option>
                ))}
              </select>
            </label>
            <button class="button secondary" type="submit">
              Save status
            </button>
          </form>
          <form method="post" action={`${action}/labels`} class="form pad">
            <label>
              <span>
                Labels <small>Separate with commas</small>
              </span>
              <input name="labels" value={item.labels.join(", ")} maxlength={300} autocomplete="off" />
            </label>
            <button class="button secondary" type="submit">
              Save labels
            </button>
          </form>
          <div class="form pad">
            <span class="field">Hand it to your agent</span>
            <button
              class="button secondary"
              type="button"
              data-copy={`Use the frondback skill to work on feedback item ${item.number}.`}
            >
              Copy prompt
            </button>
          </div>
          <dl class="facts pad">
            {item.pr_url ? (
              <>
                <dt>Pull request</dt>
                <dd>
                  <a href={item.pr_url} rel="noreferrer">
                    {item.pr_url.replace(/^https:\/\/(www\.)?/, "")}
                  </a>
                </dd>
              </>
            ) : null}
            {item.email ? (
              <>
                <dt>Email</dt>
                <dd>{item.email}</dd>
              </>
            ) : null}
            {context.page ? (
              <>
                <dt>Page</dt>
                <dd>
                  <a href={context.page} rel="noreferrer">
                    {context.page}
                  </a>
                </dd>
              </>
            ) : null}
            {context.source ? (
              <>
                <dt>Opened from</dt>
                <dd>{context.source}</dd>
              </>
            ) : null}
            {Object.entries(context.details ?? {}).map(([name, value]) => (
              <>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </>
            ))}
            {(["browser", "screen", "language", "version"] as const).map((key) =>
              context[key] ? (
                <>
                  <dt>{key[0]!.toUpperCase() + key.slice(1)}</dt>
                  <dd>{context[key]}</dd>
                </>
              ) : null,
            )}
          </dl>
          {item.kind === "idea" && !item.confirmed && !item.merged_number ? (
            <form method="post" action={`${action}/publish`} class="form pad">
              <button class="button secondary" type="submit">
                Post on the board
              </button>
            </form>
          ) : null}
          {item.kind === "idea" && item.confirmed && !item.merged_number ? (
            <form method="post" action={`${action}/hidden`} class="form pad">
              <input type="hidden" name="hidden" value={item.hidden ? "0" : "1"} />
              <button class="button secondary" type="submit">
                {item.hidden ? "Show on the board" : "Hide from the board"}
              </button>
            </form>
          ) : null}
          {item.merged_number ? null : (
            <details>
              <summary>Merge a duplicate</summary>
              <form method="post" action={`${action}/merge`} class="form">
                <label>
                  Number of the item to keep
                  <input name="into" inputmode="numeric" pattern="[0-9]+" required />
                </label>
                <button class="button secondary" type="submit">
                  Merge into that one
                </button>
              </form>
            </details>
          )}
          <details>
            <summary>Delete</summary>
            <form method="post" action={`${action}/delete`} class="form">
              <p class="hint">This can't be undone.</p>
              <button class="button danger" type="submit" name="scope" value="item">
                Delete this item
              </button>
              {item.person_id ? (
                <button class="button danger" type="submit" name="scope" value="person">
                  Delete everything from {who(item)}
                </button>
              ) : null}
            </form>
          </details>
        </aside>
      </div>
    </Layout>
  );
}
