import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "../fixtures";
import { createAuthenticatedWorkspace } from "../helpers/auth";
import {
  createHelpCenterArticle,
  createHelpCenterSection,
  helpCenterArticleRow,
  helpCenterArticleUrl,
  helpCenterUrl,
  openHelpCenterArticle,
  openPublicHelpCenter,
  publicHelpCenterArticleLink,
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
});
