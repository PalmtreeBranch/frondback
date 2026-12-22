# Put it where it fits

Loading the script shows nothing. You choose the places, and one good place is often enough: the settings page, the help page, or wherever people send feedback today.

```html
<script src="https://feedback.example.com/widget.js" defer></script>
```

## Your own button

Any button in your product can open the form. Use a button and not a link, because routers and loading bars react to links.

```html
<button data-frondback-open="bug" data-frondback-source="Invoice page">Report a problem</button>
```

`data-frondback-open` is `bug`, `idea` or `comment`. Leave it empty to let people choose between a bug and an idea. `data-frondback-source` is a name for the place, and you see it in the inbox.

## Inside a page

The form can sit in the page itself, for example in settings or profile. It is a plain HTML element, so it works in any framework.

```html
<frondback-form kind="idea" source="Settings"></frondback-form>
```

## After a moment

Ask a short question when someone has just finished something. It appears in the corner and never blocks the page.

```js
window.Frondback?.ask({ id: "first-export", title: "How was your first export?" });
```

A person sees each `id` once, and at most one question a day. Add `every: 90` to ask again after 90 days. Answers arrive as private comments.

## When something breaks

Pass the error along where your code catches it. The person writes what they were doing, and your agent gets both.

```js
window.Frondback?.ask({ id: "export-failed", error, details: { invoice: "2041" } });
```

On an error page a button works better, because the person has already stopped:

```js
window.Frondback?.open({ kind: "bug", source: "Error page", error });
```

Add `data-ask-on-error` to the script to offer a report after errors nobody caught, once a day at most.

## A floating button

Add `data-launcher="button"` to the script, or `"icon"` for a smaller one. It shows on every page that loads the script, so load it only where it helps.

## Match your product

The form follows your colours and your font through three CSS variables:

```css
:root {
  --frondback-accent: #13722f;
  --frondback-on-accent: #ffffff;
  --frondback-font: "Your font", sans-serif;
}
```

It follows the device's light or dark setting. Set `data-theme="light"` or `"dark"` on the script if your product only has one.

[CONNECT.md](../CONNECT.md) lists every attribute, option and event.

## If the script is blocked

Some ad blockers stop feedback scripts. A click then does nothing, unless your code notices. [CONNECT.md](../CONNECT.md#4-put-it-where-it-fits) has a small function that tells the person instead.
