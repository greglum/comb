import { page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import { Sidebar, SidebarProvider, useSidebar } from "../components/ui/sidebar";
import { render } from "../../test/render";
import { useCombSidebar } from "./useCombSidebar";

const RESTORE_KEY = "t3comb:restore-sidebar";

function Entry() {
  useCombSidebar();
  return <p>Comb entry</p>;
}

/** As in the app, the hook sits inside the sidebar, which is built anew at phone width. */
function Probe() {
  const { open } = useSidebar();
  return (
    <>
      <Sidebar>
        <Entry />
      </Sidebar>
      <p>{open ? "Sidebar open" : "Sidebar closed"}</p>
    </>
  );
}

async function leaveCombWhileNarrow(navigate: () => Promise<void>) {
  const phoneSidebar = () => document.querySelector('[data-sidebar="sidebar"][data-mobile="true"]');
  await page.viewport(390, 800);
  await expect.poll(phoneSidebar).not.toBeNull();
  await navigate();
  await page.viewport(1280, 800);
  await expect.poll(phoneSidebar).toBeNull();
}

const renderProbe = (path: string, open: boolean) =>
  render(
    <SidebarProvider defaultOpen={open}>
      <Probe />
    </SidebarProvider>,
    { router: path },
  );

/** Enters Comb and loads the page again there, after other windows changed the shared flag. */
async function reloadInComb(open: boolean, sharedFlag: string | null) {
  await page.viewport(1280, 800);
  sessionStorage.removeItem(RESTORE_KEY);
  localStorage.removeItem(RESTORE_KEY);
  await using before = await renderProbe("/", open);
  await before.router!.navigate({ to: "/comb" });
  await expect.element(before.getByText("Sidebar closed")).toBeVisible();
  expect(localStorage.getItem(RESTORE_KEY)).toBe(open ? "1" : null);
  if (sharedFlag === null) localStorage.removeItem(RESTORE_KEY);
  else localStorage.setItem(RESTORE_KEY, sharedFlag);
  await before.unmount();
  return await renderProbe("/comb", false);
}

describe("useCombSidebar", () => {
  it("restores the sidebar after a reload even if another window took the shared flag", async () => {
    await using screen = await reloadInComb(true, null);
    await leaveCombWhileNarrow(() => screen.router!.navigate({ to: "/" }));
    await expect.element(screen.getByText("Sidebar open")).toBeVisible();
  });

  it("leaves a sidebar the user had closed alone after a reload when another window set the flag", async () => {
    await using screen = await reloadInComb(false, "1");
    await leaveCombWhileNarrow(() => screen.router!.navigate({ to: "/" }));
    await expect.element(screen.getByText("Sidebar closed")).toBeVisible();
    // Still there for the window that stored it.
    expect(localStorage.getItem(RESTORE_KEY)).toBe("1");
  });

  it("restores the sidebar after a quit in Comb, which ends the session", async () => {
    await page.viewport(1280, 800);
    sessionStorage.removeItem(RESTORE_KEY);
    localStorage.setItem(RESTORE_KEY, "1");
    await using screen = await renderProbe("/", false);
    await expect.element(screen.getByText("Sidebar open")).toBeVisible();
    expect(localStorage.getItem(RESTORE_KEY)).toBeNull();
  });
});
