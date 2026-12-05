// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Header from "./Header";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchAdminUnreadCount: vi.fn(),
  fetchAdminSupportMessages: vi.fn(),
  fetchCities: vi.fn(),
}));

vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchAdminUnreadCount: mocks.fetchAdminUnreadCount,
  fetchAdminSupportMessages: mocks.fetchAdminSupportMessages,
  fetchCities: mocks.fetchCities,
}));

beforeEach(() => {
  mocks.store = {
    user: { id: 9, username: "Support lead", email: "lead@example.test", is_staff: true },
    name: "Support lead",
    cartCount: 0,
    hydrated: true,
    language: "EN",
    city: "Tashkent",
    setCity: vi.fn(),
    setLanguage: vi.fn(),
    signOut: vi.fn(),
  };
  mocks.fetchCities.mockResolvedValue([]);
  // A single page of the list would only ever show what fits on it.
  mocks.fetchAdminSupportMessages.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("shows the server's unread count for staff, not a count of one list page", async () => {
  mocks.fetchAdminUnreadCount.mockResolvedValue(137);
  render(<Header />);

  fireEvent.click(screen.getByRole("button", { name: "Open account menu for Support lead" }));
  const messages = await screen.findByRole("menuitem", { name: /Messages/ });
  expect(await screen.findByText("137")).toBeTruthy();
  expect(messages.textContent).toContain("137");
  expect(mocks.fetchAdminUnreadCount).toHaveBeenCalled();
  expect(mocks.fetchAdminSupportMessages).not.toHaveBeenCalled();
});

it("does not poll the unread count for customers", async () => {
  mocks.store = {
    ...mocks.store,
    user: { id: 3, username: "Buyer", email: "buyer@example.test", is_staff: false },
  };
  render(<Header />);
  await screen.findByRole("button", { name: "Open account menu for Buyer" });
  expect(mocks.fetchAdminUnreadCount).not.toHaveBeenCalled();
});
