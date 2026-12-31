import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AuthWrapper from "./AuthWrapper";

const { signOut, logout, storeState } = vi.hoisted(() => {
  const logout = vi.fn();
  const storeState = {
    user: { id: "u1", username: "agnibha", displayName: "Agnibha" } as any,
    token: null as string | null,
    logout,
    login: vi.fn(),
    fetchProfile: vi.fn().mockResolvedValue(true),
    silentRefresh: vi.fn(),
  };
  return { signOut: vi.fn(), logout, storeState };
});

vi.mock("next-auth/react", () => ({
  signOut,
  useSession: () => ({ data: null, status: "unauthenticated" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));

vi.mock("web/store/useAuthStore", () => ({
  useAuthStore: Object.assign(() => storeState, { getState: () => storeState }),
}));

vi.mock("web/store/useThemeStore", () => ({
  useThemeStore: () => ({ currentTheme: "Obsidian", setTheme: vi.fn(), customImage: null }),
}));

vi.mock("web/store/usePlayerStore", () => ({
  usePlayerStore: () => ({ playSongAndContinue: vi.fn(), addToQueue: vi.fn() }),
}));

vi.mock("web/lib/useUserAvatar", () => ({
  useUserAvatar: () => null,
}));

vi.mock("web/lib/search", () => ({
  searchYouTube: vi.fn(),
}));

vi.mock("web/components/BrandLogo", () => ({
  default: () => null,
}));

vi.mock("web/components/SongArtwork", () => ({
  default: () => null,
}));

describe("AuthWrapper account menu sign out", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("signs out when Sign out is tapped in the mobile header menu", async () => {
    render(
      <AuthWrapper>
        <div data-testid="child" />
      </AuthWrapper>
    );

    // The header renders a mobile and a desktop copy of the account menu;
    // index 0 is the mobile one used on phone-width viewports.
    const toggle = (await screen.findAllByRole("button", { name: "Account menu" }))[0];
    fireEvent.click(toggle);

    const item = screen.getAllByRole("menuitem", { name: /sign out/i })[0];

    // A tap dispatches mousedown first. The outside-click closer must treat the
    // menu's own items as "inside", otherwise the menu unmounts here and the
    // button never receives its click event (the bug this test guards).
    fireEvent.mouseDown(item);
    expect(screen.getAllByRole("menuitem", { name: /sign out/i }).length).toBeGreaterThan(0);

    fireEvent.click(item);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("still closes the menu when clicking outside of it", async () => {
    render(
      <AuthWrapper>
        <div data-testid="child" />
      </AuthWrapper>
    );

    fireEvent.click((await screen.findAllByRole("button", { name: "Account menu" }))[0]);
    expect(screen.getAllByRole("menuitem", { name: /sign out/i }).length).toBeGreaterThan(0);

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menuitem", { name: /sign out/i })).toBeNull();
  });
});
