# Privacy and security

Frondback stores people's feedback in your database and sends it nowhere else, apart from the emails that go through your own email account.

## What a report holds

| | Bug | Comment | Idea |
| --- | --- | --- | --- |
| What the person wrote | Yes | Yes | Yes, public |
| Email address | If they give it | If they give it | Yes, never shown |
| Page address, browser, screen size, language | Yes | Yes | No |
| Console errors | The last 20 | No | No |
| Screenshot | If they add one | No | No |

The form has a "What gets sent with this" list, so people can read all of it before they send. They see the screenshot too.

## What is removed first

This happens in the person's browser, before anything is sent:

- Everything typed into fields is covered in screenshots.
- Anything you mark with `data-frondback-mask` is covered too.
- Sign-in tokens, common kinds of keys and email addresses are taken out of page addresses and console errors.

The filters catch common patterns, not everything. Mask what is sensitive on a page, or leave the form off that page.

## What is public

Ideas, their votes and your replies to them. Bug reports, comments, screenshots and email addresses never appear on the board.

An idea from someone who isn't signed in to your product is posted only after they confirm by email.

## Deleting

Open any item from a person and choose to delete everything from them. That removes their reports, ideas, votes and address from the database. Your database backups are your own.

## Your privacy policy

Mention what is stored: what the person writes, their email if they give it, and for bug reports the page address, the browser, recent console errors and an optional screenshot.

## Found a security problem?

Please don't open a public issue. [SECURITY.md](../SECURITY.md) says how to report it.
