import { expect, type Page } from "@playwright/test";

import { waitForHydration } from "./hydration";
import { fillEditor } from "./posts";
import { publicBoardUrl } from "./urls";

/**
 * The dashboard's help center, exercised the way an editor uses it.
 *
 * The article editor is reached through the section it belongs to rather than
 * by URL: the section page is where "New article" lives and where a saved
 * article lands, so walking that path is what a save has to keep working.
 */

/** The section row on the help center index, by name. */
const sectionLink = (page: Page, name: string) =>
  page.getByRole("link").filter({ has: page.getByText(name, { exact: true }) });

/** One section's row in the help center index's table. */
export const helpCenterSectionRow = (page: Page, name: string) =>
  page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });

/**
 * One article's row in a section's table.
 *
 * The title link is the row's whole identity, so filtering by it also keeps the
 * assertion working when another row's title contains this one.
 */
export const helpCenterArticleRow = (page: Page, title: string) =>
  page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });

/**
 * One article's link on the public help center index.
 *
 * Not matched by accessible name: the row's link also carries the excerpt and
 * the archived badge, so the name is "title, excerpt…" rather than the title
 * alone. Filtering on the title's own element is what keeps the locator stable
 * as the excerpt changes.
 */
export const publicHelpCenterArticleLink = (page: Page, title: string) =>
  page
    .getByRole("link")
    .filter({ has: page.getByText(title, { exact: true }) });

/**
 * One section's card on the public index.
 *
 * The index renders each section as a `section` holding its heading, so the
 * card is what a test scopes to when it cares which section an article is
 * listed under — not merely that both exist on the page.
 */
export const publicHelpCenterSection = (page: Page, name: string) =>
  page
    .getByRole("heading", { name, exact: true })
    .locator("xpath=ancestor::section[1]");

export const helpCenterUrl = (workspaceName: string) =>
  `${publicBoardUrl(workspaceName)}/help`;

export const helpCenterArticleUrl = (workspaceName: string, slug: string) =>
  `${helpCenterUrl(workspaceName)}/articles/${slug}`;

/** Opens the dashboard's help center from the sidebar. */
export async function openHelpCenter(page: Page) {
  await page.getByRole("link", { name: "Help center", exact: true }).click();
  await expect(page).toHaveURL(/\/help-center\/?$/);
}

/**
 * Creates a section through the index dialog and resolves on the index, with
 * the new row visible.
 */
export async function createHelpCenterSection(
  page: Page,
  name: string,
  description?: string
) {
  await openHelpCenter(page);
  await page.getByRole("button", { name: "New section" }).click();

  const dialog = page.getByRole("dialog", { name: "New section" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name").fill(name);

  if (description !== undefined) {
    await dialog.getByLabel("Description").fill(description);
  }

  await dialog.getByRole("button", { name: "Create section" }).click();
  await expect(dialog).toBeHidden();
  await expect(sectionLink(page, name)).toBeVisible();
}

/**
 * Opens a section from the index.
 *
 * The index is re-read every time rather than assuming the page is already
 * there, because a save navigates back to a section and a later call would
 * otherwise run against whichever page the previous step left behind.
 */
export async function openHelpCenterSection(page: Page, name: string) {
  await openHelpCenter(page);
  await sectionLink(page, name).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

/**
 * Writes an article in the given section and saves it as a draft.
 *
 * A fresh article is a draft — publication is the dialog's job — so this is the
 * plain save an editor makes first, and it must land back on the section with
 * the row present.
 */
export async function createHelpCenterArticle(
  page: Page,
  input: {
    content: string;
    section: string;
    title: string;
  }
) {
  await openHelpCenterSection(page, input.section);

  // A link, not a button: the create action is a `Button` rendered as a router
  // `Link`, which gives it the anchor role and the client-side navigation.
  await page.getByRole("link", { name: "New article" }).click();
  await expect(page).toHaveURL(/\/help-center\/[^/]+\/new$/);

  const title = page.getByLabel("Title", { exact: true });
  await title.fill(input.title);
  await fillEditor(page, input.content);

  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page).toHaveURL(/\/help-center\/[^/]+\/?$/);
  await expect(helpCenterArticleRow(page, input.title)).toBeVisible();
}

/** Opens a saved article's editor from its section's table. */
export async function openHelpCenterArticle(page: Page, title: string) {
  const link = page.getByRole("link", { name: title, exact: true });
  await expect(link).toBeVisible();
  await link.click();

  await expect(page).toHaveURL(/\/help-center\/article\/[^/]+$/);
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);
}

/**
 * Publishes an article under the given slug.
 *
 * Opens the article from its section's table first, because a save already
 * navigated away: the editor is never the page a previous step left open.
 * Publishing then navigates to the section the write landed in, so the row's
 * state is what the caller reads afterwards.
 */
export async function publishHelpCenterArticle(
  page: Page,
  input: { slug: string; title: string }
) {
  await openHelpCenterArticle(page, input.title);

  await page.getByRole("button", { name: "Publish", exact: true }).click();

  const dialog = page.getByRole("alertdialog", { name: "Publish article" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Slug").fill(input.slug);
  await dialog.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(page).toHaveURL(/\/help-center\/[^/]+\/?$/);
  await expect(helpCenterArticleRow(page, input.title)).toContainText(
    "Published"
  );
}

/**
 * Opens a workspace's public help center as a visitor and resolves once the
 * page is interactive.
 */
export async function openPublicHelpCenter(page: Page, workspaceName: string) {
  await page.goto(helpCenterUrl(workspaceName));
  await waitForHydration(page);
}
