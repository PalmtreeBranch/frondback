document.addEventListener("click", async (event) => {
  const copy = event.target.closest("[data-copy]");
  if (copy) {
    const label = copy.dataset.label ?? (copy.dataset.label = copy.textContent);
    try {
      await navigator.clipboard.writeText(copy.dataset.copy);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Couldn't copy";
    }
    setTimeout(() => (copy.textContent = label), 2000);
  }
  // The settings page shows the real widget.
  const example = event.target.closest("[data-try]")?.dataset.try;
  if (example === "float") window.Frondback?.open();
  if (example === "moment") window.Frondback?.ask({ id: "example", title: "How was your first export?", text: "One sentence is enough.", force: true });
  if (example === "error") window.Frondback?.ask({ id: "example", error: new Error("Example error from the settings page"), force: true });
});

// Votes without a page load. The form still works on its own.
document.addEventListener("submit", async (event) => {
  const form = event.target.closest(".vote");
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector("button");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(form.action, { method: "POST", body: new URLSearchParams(new FormData(form)) });
    if (new URL(response.url).pathname === "/sign-in") return void (location.href = response.url);
    if (!response.ok) throw new Error();
    const voted = button.getAttribute("aria-pressed") !== "true";
    const count = button.querySelector("span");
    const votes = Number(count.textContent) + (voted ? 1 : -1);
    button.setAttribute("aria-pressed", String(voted));
    button.setAttribute("aria-label", `${voted ? "Remove your vote from" : "Vote for"} ${form.dataset.title}. ${votes} ${votes === 1 ? "vote" : "votes"}`);
    count.textContent = votes;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      count.animate([{ transform: `translateY(${voted ? 8 : -8}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    }
    button.disabled = false;
  } catch {
    location.reload();
  }
});
