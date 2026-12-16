// Dialogen får en kopia vid window.print(). När anropet kommer tillbaka
// tar Graf bort sina egna sidor. Ersätter vi dem före det kan React inte
// längre ta bort just de noderna, och provet läser en tom utskrift.
export async function printedGraph(page) {
  await page.waitForFunction(() => window.printed && document.querySelector("#print")?.childElementCount === 0);
  const print = page.locator("#print");
  await print.evaluate(el => {
    el.innerHTML = window.printed;
    window.printed = null;
  });
  return print;
}
