import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { CombIcon } from "./CombIcon";

it("draws the comb in the text color, with only the middle tooth at full strength", async () => {
  await using view = await render(<CombIcon />);
  const svg = view.container.querySelector("svg[data-comb-icon]");
  expect(svg?.getAttribute("aria-hidden")).toBe("true");
  expect(svg?.getAttribute("stroke")).toBe("currentColor");

  const bright = [...(svg?.querySelectorAll("path") ?? [])].filter(
    (path) => path.closest("[opacity]") === null,
  );
  expect(bright.map((path) => path.getAttribute("d"))).toEqual(["M6 12H19"]);
});
