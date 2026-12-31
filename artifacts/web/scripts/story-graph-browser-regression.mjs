// Browser check for the story graph page.
//
// The page draws the graph with Mermaid, then finds each plotted path in the
// finished drawing and turns it into a button. That lookup depends on markup
// Mermaid is free to change, and when it stops matching nothing throws: the
// drawing still appears, but no path in it can be selected. Type checks and
// builds cannot see that, so this check uses the page the way a reader would.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const base = process.env.STORY_GRAPH_REGRESSION_BASE_URL ?? "http://localhost:22333";
const worldId = 7;
const emptyWorldId = 8;
const at = (minute) => `2026-08-25T12:${String(minute).padStart(2, "0")}:00.000Z`;

const world = (id, title) => ({
  id,
  repoOwner: "example",
  repoName: "example-world",
  title,
  pathCount: 0,
  savedMomentCount: 0,
  stewardId: null,
  canonBranchRef: "main",
  seed: null,
  createdAt: at(0),
  updatedAt: at(0),
});

const path = (id, title, state, originPathId = null) => ({
  id,
  storyworldId: worldId,
  branchRef: `path/${id}`,
  title,
  originPathId,
  state,
  createdAt: at(id),
  updatedAt: at(id),
});

// Ids that share a prefix, a branch off a branch, and titles with characters
// that Mermaid's own syntax uses.
const paths = [
  path(1, "The lantern road", "published-canon"),
  path(12, 'A "quoted" turn; 100% #1', "open", 1),
  path(13, "L'été, a title long enough to be cut on the drawing", "proposed", 12),
  path(2, "The other shore", "published-alternate"),
];

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  const pageErrors = [];
  let servedPaths = paths;
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // Every API call is answered here, so the check needs no server or database.
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === `/api/storyworlds/${worldId}`) return json(route, world(worldId, "Lantern World"));
    if (pathname === `/api/storyworlds/${worldId}/paths`) return json(route, servedPaths);
    if (pathname === `/api/storyworlds/${emptyWorldId}`) return json(route, world(emptyWorldId, "Quiet World"));
    if (pathname === `/api/storyworlds/${emptyWorldId}/paths`) return json(route, []);
    if (pathname === "/api/auth/me") return json(route, { error: "Authentication required" }, 401);
    return json(route, { error: "Not part of this check" }, 404);
  });

  try {
    await page.goto(`${base}/worlds/${worldId}/graph`);
    const graph = page.getByTestId("visual-story-graph");
    await graph.locator("svg").waitFor();

    // Mermaid labels the drawing as one image, which would hide its buttons
    // from screen readers. The page has to expose it as a group.
    assert.equal(await graph.locator("svg").getAttribute("role"), "group");

    // Every path is a named button in the drawing, exactly once.
    for (const { id, title } of paths) {
      const node = graph.getByRole("button", {
        name: `Select ${title} plotLINE and open its reading link`,
        exact: true,
      });
      assert.equal(await node.count(), 1, `path ${id} is not a single button in the drawing`);
    }
    assert.equal(await graph.getByRole("button").count(), paths.length, "the drawing has an unexpected button");

    const node = (id) => graph.locator(`[data-path-id="${id}"]`);
    const expectSelected = async (id) => {
      const link = page.getByTestId(`link-read-selected-${id}`);
      await link.waitFor();
      assert.match(await link.getAttribute("href"), new RegExp(`/worlds/${worldId}/paths/${id}$`));
      assert.equal(await page.getByTestId(`button-select-path-${id}`).getAttribute("aria-pressed"), "true");
      assert.equal(await node(id).getAttribute("data-selected"), "true");
      assert.equal(await graph.locator('[data-selected="true"]').count(), 1);
    };

    // Mouse, then both keys a button answers to.
    await node(12).click();
    await expectSelected(12);
    await node(1).focus();
    await page.keyboard.press("Enter");
    await expectSelected(1);
    await node(13).focus();
    await page.keyboard.press("Space");
    await expectSelected(13);

    // The list beside the drawing marks the same node.
    await page.getByTestId("button-select-path-2").click();
    await expectSelected(2);

    // When a new path arrives the drawing is replaced. The selection stays.
    servedPaths = [...paths, path(14, "A path added later", "open", 1)];
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await node(14).waitFor();
    await expectSelected(2);
    await node(14).click();
    await expectSelected(14);

    await page.getByTestId("button-reset-selection").click();
    await page.getByTestId("link-read-selected-14").waitFor({ state: "detached" });
    assert.equal(await graph.locator('[data-selected="true"]').count(), 0);

    // A later redraw doesn't bring the cleared selection back.
    servedPaths = [...servedPaths, path(15, "A path added after the reset", "open", 1)];
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await node(15).waitFor();
    assert.equal(await graph.locator('[data-selected="true"]').count(), 0);

    // A world with no paths still draws its beginning, with nothing to select.
    await page.goto(`${base}/worlds/${emptyWorldId}/graph`);
    await graph.locator("svg").waitFor();
    assert.equal(await graph.getByRole("button").count(), 0);

    assert.deepEqual(pageErrors, []);
    console.log("story graph selection regression passed");
  } catch (error) {
    // A failed screenshot must not hide the reason the check failed.
    await page.screenshot({ path: "test-results/story-graph-failure.png", fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await context.tracing.stop({ path: "test-results/story-graph-trace.zip" });
    await browser.close();
  }
}

await main();
