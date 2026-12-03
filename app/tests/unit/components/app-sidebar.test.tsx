import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cookies } from "next/headers";
import { usePathname } from "next/navigation";

import { auth } from "@/auth";
import AppLayout from "@/app/(app)/layout";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";

// The real modules reach next-auth and the database. The layout only reads the
// session's role and the sidebar_state cookie, and the sidebar only hands Sign
// out's form an action. cookies() throws outside a request, so it is mocked too.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/actions/auth", () => ({ signOutAction: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

const mockedAuth = auth as unknown as Mock;
const mockedCookies = cookies as unknown as Mock;

/**
 * The request's cookie store as the layout sees it: cookies() resolves to it,
 * because Next 16's cookies() is async. Only sidebar_state is ever set here.
 */
function withSidebarCookie(value: string | undefined) {
  const get = vi.fn((name: string) =>
    name === "sidebar_state" && value !== undefined ? { name, value } : undefined
  );
  mockedCookies.mockResolvedValue({ get });
  return get;
}

beforeEach(() => {
  withSidebarCookie(undefined);
});

function desktopSidebar() {
  // jsdom's window is 1024px wide, so useIsMobile() takes the desktop branch,
  // which is the one that carries data-state.
  const sidebar = document.querySelector('[data-slot="sidebar"]');
  expect(sidebar).not.toBeNull();
  return sidebar as HTMLElement;
}

function renderSidebar(isAdmin = false) {
  return render(
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar isAdmin={isAdmin} />
      </SidebarProvider>
    </TooltipProvider>
  );
}

// Issue #358: the (app) shell is what every logged-in page shares, so its
// landmarks are what axe reported on every page — two <main>s, and a sidebar
// that sat outside any landmark at all.
describe("AppLayout landmarks", () => {
  it("renders exactly one main landmark, around the page", async () => {
    mockedAuth.mockResolvedValue({ user: { role: "user" } });
    render(await AppLayout({ children: <p>Page body</p> }));

    const mains = screen.getAllByRole("main");
    expect(mains).toHaveLength(1);
    expect(within(mains[0]).getByText("Page body")).toBeInTheDocument();
  });

  it("puts the sidebar in a navigation landmark, outside main", async () => {
    mockedAuth.mockResolvedValue({ user: { role: "user" } });
    render(await AppLayout({ children: <p>Page body</p> }));

    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(screen.getByRole("main")).not.toContainElement(nav);
  });
});

// Issue #118: the sidebar comes back the way it was left. The layout reads the
// cookie on the server, so a collapsed sidebar is collapsed in the first paint
// rather than painting expanded and sliding shut.
describe("AppLayout sidebar state", () => {
  it("renders collapsed when sidebar_state is false", async () => {
    mockedAuth.mockResolvedValue({ user: { role: "user" } });
    const get = withSidebarCookie("false");
    render(await AppLayout({ children: <p>Page body</p> }));

    expect(get).toHaveBeenCalledWith("sidebar_state");
    expect(desktopSidebar()).toHaveAttribute("data-state", "collapsed");
  });

  // Collapsed off-canvas only moves the sidebar off-screen. Without inert, its
  // links and Sign out stay in the tab order, and since they come before the
  // page in the DOM, every load of a collapsed sidebar starts Tab on links
  // nobody can see.
  it("takes a collapsed sidebar out of the tab order, and an expanded one not", async () => {
    mockedAuth.mockResolvedValue({ user: { role: "user" } });
    withSidebarCookie("false");
    const { unmount } = render(await AppLayout({ children: <p>Page body</p> }));
    const container = () => document.querySelector('[data-slot="sidebar-container"]');
    expect(container()).toHaveAttribute("inert");
    unmount();

    withSidebarCookie(undefined);
    render(await AppLayout({ children: <p>Page body</p> }));
    expect(container()).not.toHaveAttribute("inert");
  });

  it.each([
    ["no cookie", undefined],
    ["an empty value", ""],
    ["true", "true"],
    ["any other value", "False"],
    ["garbage", "%7Bnot-a-boolean"],
  ])("renders expanded with %s", async (_label, value) => {
    mockedAuth.mockResolvedValue({ user: { role: "user" } });
    withSidebarCookie(value);
    render(await AppLayout({ children: <p>Page body</p> }));

    expect(desktopSidebar()).toHaveAttribute("data-state", "expanded");
  });
});

describe("SidebarProvider's cookie", () => {
  // jsdom defines document.cookie on Document.prototype, not on document.
  let cookieWrites: Mock;
  beforeEach(() => {
    cookieWrites = vi.fn();
    vi.spyOn(Document.prototype, "cookie", "set").mockImplementation(cookieWrites);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderWithTrigger() {
    return render(
      <TooltipProvider>
        <SidebarProvider>
          <AppSidebar isAdmin={false} />
          <SidebarTrigger />
        </SidebarProvider>
      </TooltipProvider>
    );
  }

  it("is written on each toggle, lax, for a year", async () => {
    const user = userEvent.setup();
    renderWithTrigger();
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });

    await user.click(trigger);
    expect(desktopSidebar()).toHaveAttribute("data-state", "collapsed");
    expect(cookieWrites).toHaveBeenLastCalledWith(
      "sidebar_state=false; path=/; max-age=31536000; samesite=lax"
    );

    await user.click(trigger);
    expect(desktopSidebar()).toHaveAttribute("data-state", "expanded");
    expect(cookieWrites).toHaveBeenLastCalledWith(
      "sidebar_state=true; path=/; max-age=31536000; samesite=lax"
    );
  });

  it("is written by the keyboard shortcut the same way", async () => {
    const user = userEvent.setup();
    renderWithTrigger();

    await user.keyboard("{Control>}b{/Control}");
    expect(desktopSidebar()).toHaveAttribute("data-state", "collapsed");
    expect(cookieWrites).toHaveBeenLastCalledWith(
      "sidebar_state=false; path=/; max-age=31536000; samesite=lax"
    );
  });
});

describe("AppSidebar", () => {
  it("holds the title, every link, Sign out and the version inside the nav", () => {
    renderSidebar();
    const nav = screen.getByRole("navigation", { name: "Main" });

    expect(within(nav).getByText("Finance Stack")).toBeInTheDocument();
    for (const name of ["Dashboard", "Accounts", "Settings", "About"]) {
      expect(within(nav).getByRole("link", { name })).toBeInTheDocument();
    }
    expect(within(nav).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(
      within(nav).getByRole("link", { name: /^v\d/ })
    ).toHaveAttribute("href", "/settings/about");
  });

  it("offers Admin only to an admin", () => {
    const { unmount } = renderSidebar(false);
    expect(screen.queryByRole("link", { name: "Admin" })).not.toBeInTheDocument();
    unmount();

    renderSidebar(true);
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute(
      "href",
      "/settings/admin"
    );
  });

  it("marks the current section's link active", () => {
    vi.mocked(usePathname).mockReturnValue("/dashboard/liabilities");
    renderSidebar();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "data-active"
    );
    expect(screen.getByRole("link", { name: "Accounts" })).not.toHaveAttribute(
      "data-active"
    );
  });
});
