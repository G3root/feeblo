import { PublicBoardPending } from "@feeblo/public-feature-board/components/pending";
import { createFileRoute } from "@tanstack/react-router";

import { HelpCenterArticlePage } from "@/portal/help-center/help-center-article-page";

export const Route = createFileRoute("/s/help/articles/$articleSlug")({
  // Same shape as the help center index: the article arrives through the
  // portal's Effect atoms, which the server cannot build a protocol for and
  // does not dehydrate, so the body renders in the browser. The layout above
  // still resolves the article's metadata and JSON-LD for crawlers.
  pendingComponent: PublicBoardPending,
  ssr: false,
  component: RouteComponent,
});

function RouteComponent() {
  const { articleSlug } = Route.useParams();

  return <HelpCenterArticlePage articleSlug={articleSlug} />;
}
