// Copy buttons, and the demo on the front page.
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;
  const label = (button.dataset.label ??= button.textContent);
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  setTimeout(() => (button.textContent = label), 2000);
});

// On phones the docs menu is one long row.
document.querySelector(".docs > nav [aria-current]")?.scrollIntoView({ inline: "center", block: "nearest" });

const demo = document.querySelector(".demo");
if (demo) {
  const find = (name) => demo.querySelector(`[data-${name}]`);

  const steps = [...find("steps").children];
  const step = (now) => steps.forEach((item, index) => (index === now ? item.setAttribute("aria-current", "step") : item.removeAttribute("aria-current")));

  // A shop with a real bug: nobody set a price for two ropes.
  const cart = { ropes: 1, prices: { 1: { amount: 189 } }, throwLine: 24 };
  function updateTotal() {
    find("total").textContent = "$NaN";
    const price = cart.prices[cart.ropes];
    find("total").textContent = `$${price.amount + cart.throwLine}`;
  }
  demo.addEventListener("click", (event) => {
    const change = Number(event.target.closest("[data-step]")?.dataset.step ?? 0);
    if (!change) return;
    cart.ropes = Math.min(9, Math.max(1, cart.ropes + change));
    find("count").textContent = cart.ropes;
    step(cart.ropes > 1 ? 1 : 0);
    updateTotal();
  });

  // The same fields your agent gets from the API. Long values are shortened to fit.
  const short = (text, max) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);
  function show(report, state) {
    const { page, source, browser, logs = [] } = report.context;
    const [title, ...rest] = report.body.trim().split("\n");
    const lines = {
      number: 12,
      kind: report.kind,
      reported_by_user: {
        title: short(title, 100),
        ...(rest.join(" ").trim() ? { body: short(rest.join(" ").trim(), 200) } : {}),
        source,
        page,
        browser: short(browser, 44),
        logs: logs.slice(-3).map(({ level, message }) => ({ level, message: short(message, 220) })),
      },
    };
    const code = find("report");
    code.replaceChildren();
    // One element per line, so long ones wrap under their own start. Names in one colour, values in another.
    for (const text of JSON.stringify(lines, null, 2).split("\n")) {
      const line = document.createElement("span");
      line.style.setProperty("--in", text.search(/\S/));
      const [, name = "", value] = text.trim().match(/^("[a-z_]+"(?=: ))?(.*)$/);
      line.append(Object.assign(document.createElement("b"), { textContent: name }), value);
      code.append(line);
    }
    const shot = find("shot");
    shot.hidden = !report.screenshot;
    if (report.screenshot) {
      shot.removeAttribute("width");
      shot.removeAttribute("height");
      shot.src = report.screenshot;
    }
    find("state").textContent = state;
  }
  const picture = find("shot").getAttribute("src");
  show(
    {
      kind: "bug",
      screenshot: picture,
      body: "The total says $NaN when I add a second rope",
      context: {
        source: "Cart",
        page: "https://shop.example.com/cart",
        browser: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)",
        logs: [{ level: "error", message: "TypeError: Cannot read properties of undefined (reading 'amount')\n    at updateTotal (cart.js:24:27)" }],
      },
    },
    "An example",
  );

  // Stands in for the server, so the real form works here and nothing leaves the page.
  const send = window.fetch;
  window.fetch = async (input, init) => {
    if (!String(input).endsWith("/api/feedback")) return send(input, init);
    const report = JSON.parse(init.body);
    show(report, "Your report, just now");
    step(2);
    return Response.json({ number: 12, state: "received" }, { status: 201 });
  };
  document.addEventListener("frondback:sent", ({ detail }) => {
    if (detail.source !== "Cart") return;
    const agent = demo.querySelector(".agent");
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => {
      window.Frondback.close();
      agent.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
    }, 1400);
  });

  document.addEventListener("click", (event) => {
    const example = event.target.closest("[data-try]")?.dataset.try;
    if (example === "moment") window.Frondback?.ask({ id: "example", title: "How was your first export?", text: "One sentence is enough.", force: true });
    if (example === "error") window.Frondback?.ask({ id: "example", error: new Error("Export failed: the file is empty"), force: true });
  });
}
