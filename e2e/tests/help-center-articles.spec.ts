import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "../fixtures";
import { createAuthenticatedWorkspace } from "../helpers/auth";
import {
  createHelpCenterArticle,
  createHelpCenterSection,
  helpCenterArticleRow,
  helpCenterArticleUrl,
  helpCenterSectionRow,
  helpCenterUrl,
  openHelpCenter,
  openHelpCenterArticle,
  openHelpCenterSection,
  openPublicHelpCenter,
  publicHelpCenterArticleLink,
  publicHelpCenterSection,
  publishHelpCenterArticle,
} from "../helpers/help-center";
import { waitForHydration } from "../helpers/hydration";
import { assertNoPageErrors, trackPageErrors } from "../helpers/page-errors";
import { waitForRpc } from "../helpers/rpc";
import { createTestUser } from "../helpers/test-users";
import { publicBoardUrl } from "../helpers/urls";

/**
 * The dashboard's article table, in column order: title, status, views,
 * helpful, published, updated.
 */
const VIEWS_CELL = 2;

const viewsCell = (page: Page, title: string) =>
  helpCenterArticleRow(page, title).getByRole("cell").nth(VIEWS_CELL);

test.describe("help center articles", () => {
  test.beforeEach(({ page }) => {
    trackPageErrors(page);
  });

  test.afterEach(async ({ page }) => {
    await assertNoPageErrors(page);
  });

  test("a draft article is not published to the public help center", async ({
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";
    await createHelpCenterSection(
      page,
      section,
      "Everything a new account needs."
    );

    const title = `Draft article ${randomUUID().slice(0, 8)}`;
    await createHelpCenterArticle(page, {
      content: "This article is still being written.",
      section,
      title,
    });

    // The dashboard sees every lifecycle state, so the row is there the moment
    // it is saved — as a draft, because publishing is a separate decision.
    await expect(helpCenterArticleRow(page, title)).toContainText("Draft");

    await openPublicHelpCenter(page, user.workspaceName);

    // Nothing is published, so the portal has nothing to list and the board has
    // no Help tab to open: the tab is drawn from the availability read, not
    // from the visibility switch alone.
    await expect(
      page.getByText("No documentation yet", { exact: true })
    ).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Help", exact: true })
    ).toHaveCount(0);
  });

  test("a visitor reads a published article and rates it", async ({
    browser,
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";
    await createHelpCenterSection(
      page,
      section,
      "Everything a new account needs."
    );

    // A second section with nothing published in it: publishing a section that
    // holds only drafts would disclose the shape of documentation nobody can
    // read yet, so the portal must not list it.
    await createHelpCenterSection(page, "Billing", "Plans and invoices.");

    const title = `Getting started article ${randomUUID().slice(0, 8)}`;
    const body = "Invite your team from the members page.";
    const slug = `getting-started-${randomUUID().slice(0, 8)}`;
    const reason = "It does not say what happens to pending invitations.";

    await createHelpCenterArticle(page, { content: body, section, title });
    await publishHelpCenterArticle(page, { slug, title });

    // The mirror is the same article's agent surface: the stored Markdown, with
    // no robots indexing of a copy that would compete with the page.
    const mirror = await page.request.get(
      `${publicBoardUrl(user.workspaceName)}/help/articles/raw/${slug}.md`
    );

    expect(mirror.status()).toBe(200);
    expect(mirror.headers()["x-robots-tag"]).toContain("noindex");
    expect(await mirror.text()).toContain(body);

    // The body renders in the browser, but the document a crawler reads keeps
    // the article's own metadata: the layout resolves it on the server, so
    // client-rendering the body must not take the search result with it.
    const document = await page.request.get(
      helpCenterArticleUrl(user.workspaceName, slug)
    );

    const html = await document.text();

    expect(document.status()).toBe(200);
    expect(html).toContain(
      `<title>${title} — ${user.workspaceName} help center</title>`
    );
    expect(html).toContain('"@type":"TechArticle"');

    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    trackPageErrors(visitorPage);

    try {
      await visitorPage.goto(publicBoardUrl(user.workspaceName));
      await waitForHydration(visitorPage);

      // The tab exists because there is something to open.
      await visitorPage
        .getByRole("link", { name: "Help", exact: true })
        .click();
      await expect(visitorPage).toHaveURL(/\/help$/);
      await expect(
        visitorPage.getByRole("heading", { name: "Help center", exact: true })
      ).toBeVisible();

      await expect(
        visitorPage.getByRole("heading", { name: section, exact: true })
      ).toBeVisible();
      await expect(
        visitorPage.getByRole("heading", { name: "Billing", exact: true })
      ).toHaveCount(0);

      // The view beacon fires once the article is on the page, so capturing it
      // before the click turns the counter assertion below into a round trip
      // rather than a race against the write.
      const view = waitForRpc(visitorPage, "AddHelpCenterArticleView");

      await publicHelpCenterArticleLink(visitorPage, title).click();
      await expect(
        visitorPage.getByRole("heading", { name: title, exact: true })
      ).toBeVisible();
      expect((await view).ok()).toBeTruthy();

      await expect(visitorPage.getByText(body, { exact: true })).toBeVisible();
      await expect(visitorPage.getByText("Was this helpful?")).toBeVisible();
      await expect(visitorPage.getByText("No votes yet.")).toBeVisible();

      // One verdict per reader, flipped in place: the second answer replaces the
      // first rather than adding a second vote to the tally.
      await visitorPage
        .getByRole("button", { name: "Yes", exact: true })
        .click();
      await expect(
        visitorPage.getByText("1 of 1 readers found this helpful.")
      ).toBeVisible();
      await expect(
        visitorPage.getByRole("button", { name: "Yes", exact: true })
      ).toHaveAttribute("aria-pressed", "true");

      await visitorPage
        .getByRole("button", { name: "No", exact: true })
        .click();

      // "No" asks what was missing: the verdict is recorded, and the reason is
      // the second half of the same answer.
      const reasonField = visitorPage.getByLabel("What was missing?");
      await expect(reasonField).toBeVisible();
      await expect(
        visitorPage.getByText("0 of 1 readers found this helpful.")
      ).toBeVisible();

      await reasonField.fill(reason);
      await visitorPage
        .getByRole("button", { name: "Send feedback", exact: true })
        .click();
      await expect(reasonField).toBeHidden();

      // The verdict survives a reload, which means it was stored against this
      // reader rather than drawn from the press that made it.
      await visitorPage.reload();
      await waitForHydration(visitorPage);
      await expect(
        visitorPage.getByText("0 of 1 readers found this helpful.")
      ).toBeVisible();
      await expect(
        visitorPage.getByRole("button", { name: "No", exact: true })
      ).toHaveAttribute("aria-pressed", "true");
      await assertNoPageErrors(visitorPage);
    } finally {
      await visitorContext.close();
    }

    // A reload is what makes the counters server-read rather than cached from
    // before the visit: the dashboard's table counts what the reader did.
    await page.reload();
    await expect(viewsCell(page, title)).toHaveText("1");

    // The reason is what the editor's Reader feedback panel exists for, so the
    // reader's answer has to survive the trip back into the dashboard.
    await openHelpCenterArticle(page, title);
    await expect(
      page.getByRole("heading", { name: "Reader feedback", exact: true })
    ).toBeVisible();
    await expect(page.getByText(reason, { exact: true })).toBeVisible();
  });

  test("archiving keeps the public link working and deleting ends it", async ({
    browser,
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";
    await createHelpCenterSection(page, section);

    const title = `Archivable article ${randomUUID().slice(0, 8)}`;
    const slug = `archivable-${randomUUID().slice(0, 8)}`;

    await createHelpCenterArticle(page, {
      content: "This page is about to be withdrawn.",
      section,
      title,
    });
    await publishHelpCenterArticle(page, { slug, title });

    // Archiving is not deleting: the page is withdrawn from the documentation
    // but its URL keeps resolving for the links already written down.
    await openHelpCenterArticle(page, title);
    await page.getByRole("button", { name: "More article actions" }).click();
    await page.getByRole("menuitem", { name: "Archive article" }).click();
    await expect(helpCenterArticleRow(page, title)).toContainText("Archived");

    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    trackPageErrors(visitorPage);

    try {
      await visitorPage.goto(helpCenterUrl(user.workspaceName));
      await waitForHydration(visitorPage);

      const articleLink = publicHelpCenterArticleLink(visitorPage, title);
      await expect(articleLink).toBeVisible();
      await expect(articleLink.getByText("Out of date")).toBeVisible();
      await articleLink.click();

      await expect(
        visitorPage.getByRole("heading", { name: title, exact: true })
      ).toBeVisible();
      await expect(
        visitorPage.getByText(
          "This article describes behaviour that is no longer current."
        )
      ).toBeVisible();

      // Deleting is the one action that breaks a URL readers may have
      // bookmarked, so it asks first and names the article it would remove.
      await openHelpCenterArticle(page, title);
      await page.getByRole("button", { name: "Delete article" }).click();

      const dialog = page.getByRole("alertdialog", {
        name: `Delete "${title}"?`,
      });

      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Delete article" }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole("link", { name: title, exact: true })
      ).toHaveCount(0);

      // Both the page and its Markdown mirror stop answering, which is what
      // "permanent" means for the URL the dialog warned about.
      const mirror = await page.request.get(
        `${publicBoardUrl(user.workspaceName)}/help/articles/raw/${slug}.md`
      );

      expect(mirror.status()).toBe(404);

      const missing = await visitorPage.goto(
        helpCenterArticleUrl(user.workspaceName, slug)
      );

      await waitForHydration(visitorPage);

      // A deleted article is gone at the URL, not merely unpublished: the
      // board's own 404 page answers the request with a 404, so a crawler does
      // not keep a link that will never work again.
      expect(missing?.status()).toBe(404);
      await expect(
        visitorPage.getByText("Page not found", { exact: true })
      ).toBeVisible();
      await assertNoPageErrors(visitorPage, [
        // The document is deliberately a 404, and Chromium reports that
        // status as a failed resource for the navigation itself.
        /Failed to load resource: the server responded with a status of 404/,
      ]);
    } finally {
      await visitorContext.close();
    }
  });

  test("publishing under a URL another article already uses is refused in place", async ({
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";
    await createHelpCenterSection(page, section);

    const firstTitle = `First article ${randomUUID().slice(0, 8)}`;
    const takenSlug = `taken-${randomUUID().slice(0, 8)}`;

    await createHelpCenterArticle(page, {
      content: "The first page to own this URL.",
      section,
      title: firstTitle,
    });
    await publishHelpCenterArticle(page, {
      slug: takenSlug,
      title: firstTitle,
    });

    const secondTitle = `Second article ${randomUUID().slice(0, 8)}`;

    await createHelpCenterArticle(page, {
      content: "The second page to ask for it.",
      section,
      title: secondTitle,
    });
    await openHelpCenterArticle(page, secondTitle);

    await page.getByRole("button", { name: "Publish", exact: true }).click();

    const dialog = page.getByRole("alertdialog", { name: "Publish article" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Slug").fill(takenSlug);
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();

    // A refused publication keeps the dialog open on the values the editor
    // entered, so the slug can be fixed without retyping the date.
    await expect(
      page.getByText(
        "That URL is already used by another article. Choose a different slug."
      )
    ).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Slug")).toHaveValue(takenSlug);

    const secondSlug = `second-${randomUUID().slice(0, 8)}`;

    await dialog.getByLabel("Slug").fill(secondSlug);
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(helpCenterArticleRow(page, secondTitle)).toContainText(
      "Published"
    );

    // The slug is not a form field, so a later save cannot move the URL the
    // publication chose: editing a live page's title is not renaming its link.
    await openHelpCenterArticle(page, secondTitle);

    const renamedTitle = `${secondTitle} renamed`;
    await page.getByLabel("Title", { exact: true }).fill(renamedTitle);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveURL(/\/help-center\/[^/]+\/?$/);

    const renamed = await page.request.get(
      `${publicBoardUrl(user.workspaceName)}/help/articles/${secondSlug}`
    );

    expect(renamed.status()).toBe(200);
    expect(await renamed.text()).toContain(renamedTitle);
  });

  test("a section's description and icon reach the portal", async ({
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";
    const description = "Everything a new account needs.";

    await createHelpCenterSection(page, section, description);

    // A section is only listed on the portal while it holds something a reader
    // can open, so the description assertion needs a published article.
    const title = `Section article ${randomUUID().slice(0, 8)}`;

    await createHelpCenterArticle(page, {
      content: "A page so the section is public.",
      section,
      title,
    });
    await publishHelpCenterArticle(page, {
      slug: `section-${randomUUID().slice(0, 8)}`,
      title,
    });

    // The row carries what the dialog wrote, not only the name.
    await openHelpCenter(page);
    await expect(helpCenterSectionRow(page, section)).toContainText(
      description
    );

    // Renaming keeps the section's URL and its articles — the dialog edits all
    // three fields at once.
    await page.getByRole("button", { name: `Actions for ${section}` }).click();
    await page.getByRole("menuitem", { name: "Edit section" }).click();

    const dialog = page.getByRole("dialog", { name: "Edit section" });

    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Name").fill("Getting set up");
    await dialog
      .getByLabel("Description")
      .fill("Setup steps for a new account.");

    // The picker is a popover with a searchable icon grid; the trigger shows
    // only the label, so the row's sprite is where the choice becomes visible.
    await dialog.getByRole("button", { name: "Choose icon" }).click();
    await page.getByPlaceholder("Search icons…").fill("jetpack");
    await page.getByRole("gridcell", { name: "Jetpack" }).click();

    const save = waitForRpc(page, "UpdateHelpCenterTopic");

    await dialog.getByRole("button", { name: "Save section" }).click();
    expect((await save).ok()).toBeTruthy();
    await expect(dialog).toBeHidden();

    const renamed = helpCenterSectionRow(page, "Getting set up");

    await expect(renamed).toContainText("Setup steps for a new account.");
    await expect(
      renamed.locator(
        'svg[data-slot="tabler-icon"] use[href="#tabler-filled-jetpack"]'
      )
    ).toHaveCount(1);

    await openPublicHelpCenter(page, user.workspaceName);

    await expect(
      page.getByRole("heading", { name: "Getting set up", exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Setup steps for a new account.", { exact: true })
    ).toBeVisible();
  });

  test("moving an article between sections refreshes both lists", async ({
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const from = "Getting started";
    const to = "Billing";

    await createHelpCenterSection(
      page,
      from,
      "Everything a new account needs."
    );
    await createHelpCenterSection(page, to, "Plans and invoices.");

    const title = `Movable article ${randomUUID().slice(0, 8)}`;
    const slug = `movable-${randomUUID().slice(0, 8)}`;

    await createHelpCenterArticle(page, {
      content: "This article changes sections.",
      section: from,
      title,
    });
    await publishHelpCenterArticle(page, { slug, title });

    // The section control is a set of pressed chips rather than a select.
    await openHelpCenterArticle(page, title);

    const billingChip = page.getByRole("button", { name: to, exact: true });

    await billingChip.click();
    await expect(billingChip).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    // The save lands on the section the article joined, and the old list is
    // refetched too — the pair of reads the editor's invalidation covers.
    await expect(
      page.getByRole("heading", { name: to, exact: true })
    ).toBeVisible();
    await expect(helpCenterArticleRow(page, title)).toContainText("Published");

    await openHelpCenterSection(page, from);
    // The list starts empty and loads its window separately from the heading,
    // so a bare count of zero would pass before the page had read anything.
    // The empty state is the page's own answer that the section holds none.
    await expect(
      page.getByText("No articles yet", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: title, exact: true })
    ).toHaveCount(0);

    // The portal groups the article under the section it now belongs to, and
    // the section it left is not listed while it holds nothing readable.
    await openPublicHelpCenter(page, user.workspaceName);

    const billing = publicHelpCenterSection(page, to);

    await expect(billing).toBeVisible();
    await expect(
      billing
        .getByRole("link")
        .filter({ has: page.getByText(title, { exact: true }) })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: from, exact: true })
    ).toHaveCount(0);

    // Moving a page is not renaming its URL.
    const response = await page.request.get(
      helpCenterArticleUrl(user.workspaceName, slug)
    );

    expect(response.status()).toBe(200);
  });

  test("unpublishing and restoring an article changes what readers can open", async ({
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";

    await createHelpCenterSection(page, section);

    const title = `Withdrawn article ${randomUUID().slice(0, 8)}`;
    const slug = `withdrawn-${randomUUID().slice(0, 8)}`;
    const articleUrl = helpCenterArticleUrl(user.workspaceName, slug);
    const mirrorUrl = `${publicBoardUrl(user.workspaceName)}/help/articles/raw/${slug}.md`;

    await createHelpCenterArticle(page, {
      content: "The article is withdrawn and restored.",
      section,
      title,
    });
    await publishHelpCenterArticle(page, { slug, title });

    // Published: the page and its mirror both answer.
    expect((await page.request.get(articleUrl)).status()).toBe(200);
    expect((await page.request.get(mirrorUrl)).status()).toBe(200);

    // Turning it into a draft keeps the row but takes the URL away.
    await openHelpCenterArticle(page, title);
    await page
      .getByRole("button", { name: "Turn into draft", exact: true })
      .click();
    await expect(helpCenterArticleRow(page, title)).toContainText("Draft");
    expect((await page.request.get(articleUrl)).status()).toBe(404);
    expect((await page.request.get(mirrorUrl)).status()).toBe(404);

    // Publishing again brings the same URL back — the slug did not move.
    await publishHelpCenterArticle(page, { slug, title });
    expect((await page.request.get(articleUrl)).status()).toBe(200);

    // Archiving is the softer withdrawal: the page stays and says so.
    await openHelpCenterArticle(page, title);
    await page.getByRole("button", { name: "More article actions" }).click();
    await page.getByRole("menuitem", { name: "Archive article" }).click();
    await expect(helpCenterArticleRow(page, title)).toContainText("Archived");
    expect((await page.request.get(articleUrl)).status()).toBe(200);

    // Restoring goes back to a draft, not straight to what readers had.
    await openHelpCenterArticle(page, title);
    await page
      .getByRole("button", { name: "Restore to draft", exact: true })
      .click();
    await expect(helpCenterArticleRow(page, title)).toContainText("Draft");
    expect((await page.request.get(articleUrl)).status()).toBe(404);
  });

  test("hiding the help center takes its pages and Markdown mirror away", async ({
    page,
  }) => {
    const user = createTestUser();
    const workspace = await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";

    await createHelpCenterSection(page, section);

    const title = `Private article ${randomUUID().slice(0, 8)}`;
    const slug = `private-${randomUUID().slice(0, 8)}`;
    const articleUrl = helpCenterArticleUrl(user.workspaceName, slug);
    const mirrorUrl = `${publicBoardUrl(user.workspaceName)}/help/articles/raw/${slug}.md`;

    await createHelpCenterArticle(page, {
      content: "Documentation the workspace can hide.",
      section,
      title,
    });
    await publishHelpCenterArticle(page, { slug, title });

    expect((await page.request.get(articleUrl)).status()).toBe(200);

    await page.goto(
      `${workspace.organizationUrl}/settings/help-center-privacy`
    );

    const privacy = page.getByRole("switch");

    await expect(privacy).toBeChecked();
    await privacy.click();
    await expect(page.getByText("Help center privacy updated")).toBeVisible();
    await expect(privacy).not.toBeChecked();

    // The gate is read per request, so the article page, the mirror and the
    // index all stop answering. Hiding is not just a missing tab.
    await expect
      .poll(async () => (await page.request.get(articleUrl)).status(), {
        timeout: 15_000,
      })
      .toBe(404);
    expect((await page.request.get(mirrorUrl)).status()).toBe(404);
    expect(
      (await page.request.get(helpCenterUrl(user.workspaceName))).status()
    ).toBe(404);

    // Switching it back restores the documentation without republishing.
    await expect(privacy).toBeEnabled();
    await privacy.click();
    await expect(privacy).toBeChecked();
    await expect
      .poll(async () => (await page.request.get(articleUrl)).status(), {
        timeout: 15_000,
      })
      .toBe(200);
  });

  test("the portal search finds an article and says when nothing matches", async ({
    page,
  }) => {
    const user = createTestUser();
    await createAuthenticatedWorkspace(page, user);

    const section = "Getting started";

    await createHelpCenterSection(page, section);

    const title = `Searchable article ${randomUUID().slice(0, 8)}`;

    await createHelpCenterArticle(page, {
      content: "Exports are documented on this page.",
      section,
      title,
    });
    await publishHelpCenterArticle(page, {
      slug: `searchable-${randomUUID().slice(0, 8)}`,
      title,
    });

    await openPublicHelpCenter(page, user.workspaceName);

    const search = page.getByRole("searchbox", {
      name: "Search the help center",
    });

    await search.fill("searchable");

    // Ranked results replace the section tree rather than filtering it.
    await expect(publicHelpCenterArticleLink(page, title)).toBeVisible();
    await expect(page.getByText("1 article", { exact: true })).toBeVisible();

    await search.fill(`zzzz${randomUUID().replaceAll("-", "").slice(0, 8)}`);
    await expect(
      page.getByText("No matching articles", { exact: true })
    ).toBeVisible();
    await expect(publicHelpCenterArticleLink(page, title)).toHaveCount(0);
  });
});
