import { createFileRoute } from "@tanstack/react-router";

import { CombPage } from "../comb/CombPage";
import { combSearchFromUrl } from "../comb/combSearch";

export const Route = createFileRoute("/_chat/comb")({
  validateSearch: combSearchFromUrl,
  component: CombPage,
});
