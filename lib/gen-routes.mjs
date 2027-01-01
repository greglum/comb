// The build writes routeTree.gen.ts itself, but the type check runs first and needs it.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const web = join(process.argv[2], "apps/web");
const fromWeb = createRequire(join(web, "package.json"));
const fromPlugin = createRequire(fromWeb.resolve("@tanstack/router-plugin/vite"));
const { Generator, getConfig } = await import(
  pathToFileURL(fromPlugin.resolve("@tanstack/router-generator")).href
);
const config = getConfig({ autoCodeSplitting: true, target: "react" }, web);
await new Generator({ config, root: web }).run();
