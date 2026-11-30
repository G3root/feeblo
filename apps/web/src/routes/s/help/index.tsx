import { PublicBoardPending } from "@feeblo/public-feature-board/components/pending";
import { createFileRoute } from "@tanstack/react-router";

import { HelpCenterPage } from "@/portal/help-center/help-center-page";

export const Route = createFileRoute("/s/help/")({
  // The body is client-rendered: it reads its documentation through Effect
  // atoms, whose protocol is built from the browser's injected env and whose
  // values are not dehydrated into the document. A server render would build
  // the protocol from `undefined` and throw, and with that patched it would
  // still produce markup the browser cannot reproduce on its first render —
  // a hydration mismatch rather than a flash. The layout above still resolves
  // the site and the page metadata for crawlers.
  //
  // The pending state must be the board's own: the router's default is the
  // dashboard's skeleton, and for an `ssr: false` route that skeleton is what
  // the server renders into the board shell.
  pendingComponent: PublicBoardPending,
  ssr: false,
  component: HelpCenterPage,
});
