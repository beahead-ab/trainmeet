// Let the real Hub accept a single write, including its File body. Truncate
// only the reply seen by Planering, after the browser has received it.
export async function loseReceipt(page, endpoint, unavailable = null) {
  await page.evaluate(({ endpoint, unavailable }) => {
    const send = window.fetch;
    let waiting = true;
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (!waiting && path === unavailable && method === "GET") {
        window.fetch = send;
        throw new TypeError("Nätet bröts");
      }
      if (!waiting || path !== endpoint || method !== "POST") return send.call(window, input, init);
      waiting = false;
      if (!unavailable) window.fetch = send;
      const response = await send.call(window, input, init);
      if (!response.ok) return response;
      await response.arrayBuffer();
      return new Response('{"meet":', { status: response.status, headers: { "Content-Type": "application/json" } });
    };
  }, { endpoint, unavailable });
}
