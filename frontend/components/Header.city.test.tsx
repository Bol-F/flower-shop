// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApiCity } from "@/lib/api";
import Header from "./Header";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchCities: vi.fn(),
  fetchAdminUnreadCount: vi.fn(),
}));

vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchCities: mocks.fetchCities,
  fetchAdminUnreadCount: mocks.fetchAdminUnreadCount,
}));

const tashkent: ApiCity = {
  id: 1,
  name: "Tashkent",
  slug: "tashkent",
  country: "Uzbekistan",
  currency: "UZS",
  is_active: true,
  default_delivery_fee: "5.00",
  free_delivery_threshold: "100.00",
};

function mount(city: string) {
  const setCity = vi.fn();
  mocks.store = {
    user: null,
    name: "",
    cartCount: 0,
    hydrated: true,
    language: "EN",
    city,
    setCity,
    setLanguage: vi.fn(),
    signOut: vi.fn(),
  };
  render(<Header />);
  // The desktop and mobile headers each render one city switch.
  const select = screen.getAllByRole("combobox", { name: "Delivery city" })[0] as HTMLSelectElement;
  return { setCity, select };
}

const optionsOf = (select: HTMLSelectElement) =>
  [...select.options].map((option) => ({ value: option.value, disabled: option.disabled }));

beforeEach(() => {
  mocks.fetchAdminUnreadCount.mockResolvedValue(0);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("offers only the stored city when the city list cannot be loaded", async () => {
  mocks.fetchCities.mockRejectedValue(new Error("offline"));
  const { select } = mount("Tashkent");
  await waitFor(() => expect(mocks.fetchCities).toHaveBeenCalled());

  expect(optionsOf(select)).toEqual([{ value: "Tashkent", disabled: false }]);
  expect(select.value).toBe("Tashkent");
});

it("shows an unserved stored city as a choice to make, so picking a served city applies", async () => {
  mocks.fetchCities.mockResolvedValue([
    tashkent,
    { ...tashkent, id: 2, name: "Andijan", slug: "andijan", is_active: false },
  ]);
  const { select, setCity } = mount("Samarkand");

  await waitFor(() => expect(select.options).toHaveLength(2));
  expect(optionsOf(select)).toEqual([
    { value: "Samarkand", disabled: true },
    { value: "Tashkent", disabled: false },
  ]);
  expect(select.selectedOptions[0].textContent).toBe("Choose a city");

  fireEvent.change(select, { target: { value: "Tashkent" } });
  expect(setCity).toHaveBeenCalledWith("Tashkent");
});

it("matches a stored slug to its served city without a placeholder", async () => {
  mocks.fetchCities.mockResolvedValue([tashkent]);
  const { select } = mount("tashkent");

  await waitFor(() => expect(select.value).toBe("Tashkent"));
  expect(optionsOf(select)).toEqual([{ value: "Tashkent", disabled: false }]);
});
