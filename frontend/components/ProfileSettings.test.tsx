// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  OfflineError,
  type ApiCity,
  type ApiOrder,
  type ApiPaymentAttempt,
  type ApiProductDetail,
  type AuthUser,
} from "@/lib/api";
import { palettes } from "@/lib/data";
import { copy } from "@/lib/i18n";
import type { Product } from "@/lib/types";
import ProfileSettings from "./ProfileSettings";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchOrders: vi.fn(),
  fetchOAuthProviders: vi.fn(),
  fetchProducts: vi.fn(),
  fetchProduct: vi.fn(),
  fetchCities: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  updateProfile: vi.fn(),
  changePassword: vi.fn(),
  logoutEverywhere: vi.fn(),
  startOAuthLink: vi.fn(),
  unlinkOAuthProvider: vi.fn(),
  refreshCurrentUser: vi.fn(),
  initializePayment: vi.fn(),
  setAccountPassword: vi.fn(),
  beginOAuthSignIn: vi.fn(),
  requestEmailVerification: vi.fn(),
  repeatOrder: vi.fn(),
  cancelOrder: vi.fn(),
  leaveFor: vi.fn(),
  staffModuleLoaded: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: mocks.push, replace: mocks.replace }),
}));
vi.mock("@/lib/store", () => ({
  useStore: () => mocks.store,
  usePriceFormatter: () => (amount: number, currency: string) => `${currency} ${amount}`,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchOrders: mocks.fetchOrders,
  fetchOAuthProviders: mocks.fetchOAuthProviders,
  fetchProducts: mocks.fetchProducts,
  fetchProduct: mocks.fetchProduct,
  fetchCities: mocks.fetchCities,
  login: mocks.login,
  register: mocks.register,
  updateProfile: mocks.updateProfile,
  changePassword: mocks.changePassword,
  logoutEverywhere: mocks.logoutEverywhere,
  startOAuthLink: mocks.startOAuthLink,
  unlinkOAuthProvider: mocks.unlinkOAuthProvider,
  refreshCurrentUser: mocks.refreshCurrentUser,
  initializePayment: mocks.initializePayment,
  setAccountPassword: mocks.setAccountPassword,
  beginOAuthSignIn: mocks.beginOAuthSignIn,
  requestEmailVerification: mocks.requestEmailVerification,
  repeatOrder: mocks.repeatOrder,
  cancelOrder: mocks.cancelOrder,
}));
vi.mock("./account/navigation", () => ({ leaveFor: mocks.leaveFor }));
// The factory runs only when the module is imported, which shows whether it was downloaded.
vi.mock("./staff/StaffWorkspace", () => {
  mocks.staffModuleLoaded();
  return { default: () => <h1>Staff workspace</h1> };
});
vi.mock("./ProductCard", () => ({
  default: ({ product }: { product: Product }) => (
    <article data-testid="favorite-product" data-backend-id={product.backendId}>
      {product.name}: {product.price}
    </article>
  ),
}));

const tashkent: ApiCity = {
  id: 1,
  name: "Tashkent",
  slug: "tashkent",
  country: "Uzbekistan",
  currency: "UZS",
  is_active: true,
  default_delivery_fee: "0",
  free_delivery_threshold: "0",
};

const customer: AuthUser = {
  id: 1,
  username: "Customer",
  email: "customer@example.test",
  is_staff: false,
  loyalty_points: 0,
  city: "Tashkent",
  currency: "USD",
  language: "EN",
  phone: "",
  address: "",
  bio: "",
  date_joined: "2026-10-19",
  has_password: true,
  social_identities: [],
};

const apiRose: Product = {
  id: "real-api-rose",
  backendId: 741,
  slug: "real-api-rose",
  name: "Real API Rose",
  shop: "Studio",
  price: 87,
  rating: null,
  reviews: 0,
  category: "roses",
  city: "tashkent",
  vendor: "studio",
  deliveryMins: null,
  deliveryToday: null,
  isNew: false,
  popularity: 0,
  description: "Roses.",
  composition: [],
  hasSizes: false,
  palette: palettes.red,
  image: null,
  stock: 5,
  isAvailable: true,
  isInStock: true,
  isLowStock: false,
  source: "api",
};
const apiTulip: Product = {
  ...apiRose,
  id: "real-api-tulip",
  backendId: 742,
  slug: "real-api-tulip",
  name: "Real API Tulip",
  price: 42,
};

function customerStore(user: Partial<AuthUser> = {}, overrides: Record<string, unknown> = {}) {
  return {
    hydrated: true,
    user: { ...customer, ...user },
    name: "Customer",
    city: "Tashkent",
    currency: "USD",
    language: "EN",
    paymentRate: 13000,
    favorites: [],
    favoriteProducts: {},
    setUser: vi.fn(),
    signOut: vi.fn(),
    setName: vi.fn(),
    setCity: vi.fn(),
    setCurrency: vi.fn(),
    setLanguage: vi.fn(),
    showToast: vi.fn(),
    reloadCart: vi.fn(),
    toggleFavorite: vi.fn(),
    ...overrides,
  };
}

function productDetail(overrides: Partial<ApiProductDetail> = {}): ApiProductDetail {
  return {
    id: 743,
    name: "Live Peony",
    slug: "live-peony",
    price: "55.00",
    image: null,
    category_name: "Peonies",
    city_name: "Tashkent",
    city_slug: "tashkent",
    vendor_name: "Studio",
    vendor_slug: "studio",
    stock_quantity: 4,
    is_available: true,
    is_in_stock: true,
    is_low_stock: false,
    stock_status: "in_stock",
    rating_average: null,
    rating_count: 0,
    description: "Peonies.",
    category: null,
    stock: 4,
    low_stock_threshold: 2,
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-01T10:00:00Z",
    ...overrides,
  };
}

function order(overrides: Partial<ApiOrder> = {}): ApiOrder {
  return {
    id: 51,
    status: "pending",
    status_display: "Pending",
    status_timeline: [],
    user_email: customer.email,
    user_username: customer.username,
    city_name: "Tashkent",
    city_slug: "tashkent",
    vendor_name: null,
    vendor_slug: null,
    subtotal_price: "40.00",
    total_price: "40.00",
    shipping_address: "Amir Temur 1",
    phone: "+998901234567",
    payment_method: "card",
    payment_method_display: "Card",
    payment_status: "unpaid",
    payment_status_display: "Unpaid",
    payment_provider: "payme",
    payment_reference: "",
    paid_at: null,
    promo_code: null,
    discount_amount: "0.00",
    loyalty_points_earned: 0,
    delivery_address: "Amir Temur 1",
    delivery_lat: null,
    delivery_lng: null,
    delivery_date: "2026-12-06",
    delivery_time_slot: "morning",
    delivery_time_slot_display: "09:00-12:00",
    delivery_zone: null,
    delivery_requires_confirmation: false,
    assigned_courier_id: null,
    assigned_courier_name: null,
    courier_assigned_at: null,
    courier_picked_up_at: null,
    delivered_at: null,
    recipient_name: "",
    recipient_phone: "",
    gift_note: "",
    call_recipient_before_delivery: false,
    delivery_fee: "0.00",
    notes: "",
    items: [],
    notification_logs: [],
    latest_payment: null,
    created_at: "2026-12-05T10:00:00Z",
    updated_at: "2026-12-05T10:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchOrders.mockResolvedValue([]);
  mocks.fetchOAuthProviders.mockResolvedValue([]);
  mocks.fetchCities.mockResolvedValue([tashkent]);
  mocks.refreshCurrentUser.mockResolvedValue(null);
});

afterEach(cleanup);

async function settleProfile() {
  await waitFor(() => expect(screen.getByText("No orders yet")).toBeInTheDocument());
}

describe("profile favorites", () => {
  beforeEach(() => {
    mocks.store = customerStore();
  });

  it("renders real saved API products in favorites order without fetching the catalog", async () => {
    mocks.store.favorites = [apiTulip.id, apiRose.id];
    mocks.store.favoriteProducts = { [apiRose.id]: apiRose, [apiTulip.id]: apiTulip };
    render(<ProfileSettings />);
    await settleProfile();

    expect(screen.queryByText("No favorites yet")).not.toBeInTheDocument();
    const cards = screen.getAllByTestId("favorite-product");
    expect(cards.map((card) => card.textContent)).toEqual([
      "Real API Tulip: 42",
      "Real API Rose: 87",
    ]);
    expect(cards[0]).toHaveAttribute("data-backend-id", "742");
    expect(mocks.fetchProducts).not.toHaveBeenCalled();
  });

  it("never shows bundled sample data for a favorite the shop does not sell", async () => {
    // An id saved by an older build that matches a sample product in lib/data.ts.
    mocks.store.favorites = ["pink-rose-harmony"];
    mocks.fetchProduct.mockRejectedValue(new ApiError(404, { detail: "Not found." }));
    render(<ProfileSettings />);
    await settleProfile();

    expect(await screen.findByText("1 saved bouquet is no longer sold.")).toBeInTheDocument();
    expect(mocks.fetchProduct).toHaveBeenCalledWith("pink-rose-harmony");
    expect(screen.queryByTestId("favorite-product")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Pink Rose Harmony|4\.9|\(214\)/);

    fireEvent.click(screen.getByRole("button", { name: "Remove from favorites" }));
    expect(mocks.store.toggleFavorite).toHaveBeenCalledWith("pink-rose-harmony");
  });

  it("looks up a favorite saved without a product in the live catalog", async () => {
    mocks.store.favorites = ["live-peony"];
    mocks.fetchProduct.mockResolvedValue(productDetail());
    render(<ProfileSettings />);

    expect(await screen.findByTestId("favorite-product")).toHaveTextContent("Live Peony: 55");
    expect(screen.getByTestId("favorite-product")).toHaveAttribute("data-backend-id", "743");
    expect(screen.queryByText("No favorites yet")).not.toBeInTheDocument();
  });

  it("offers a retry when a saved favorite cannot be loaded", async () => {
    mocks.store.favorites = ["live-peony"];
    mocks.fetchProduct.mockRejectedValueOnce(new OfflineError());
    mocks.fetchProduct.mockResolvedValueOnce(productDetail());
    render(<ProfileSettings />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We couldn't load 1 saved bouquet.");
    expect(screen.queryByText("No favorites yet")).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(await screen.findByTestId("favorite-product")).toHaveTextContent("Live Peony: 55");
    expect(mocks.fetchProduct).toHaveBeenCalledTimes(2);
  });

  it("removes an unfavorited product immediately even when its snapshot remains cached", async () => {
    mocks.store.favorites = [apiRose.id];
    mocks.store.favoriteProducts = { [apiRose.id]: apiRose };
    const { rerender } = render(<ProfileSettings />);
    await settleProfile();
    expect(screen.getByTestId("favorite-product")).toHaveTextContent(apiRose.name);

    mocks.store.favorites = [];
    rerender(<ProfileSettings />);
    expect(screen.getByText("No favorites yet")).toBeInTheDocument();
    expect(screen.queryByTestId("favorite-product")).not.toBeInTheDocument();
  });
});

describe("profile routing", () => {
  it("shows a neutral placeholder, not the sign-up form, before saved sign-in is read", () => {
    mocks.store = customerStore({}, { hydrated: false, user: null });
    render(<ProfileSettings />);

    expect(screen.getByRole("status")).toHaveTextContent("Loading your account");
    expect(screen.queryByRole("heading", { name: "Create an account" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Password/)).not.toBeInTheDocument();
    expect(mocks.fetchOAuthProviders).not.toHaveBeenCalled();
    expect(mocks.fetchOrders).not.toHaveBeenCalled();
  });

  it("links customers directly to focusable account sections", async () => {
    mocks.store = customerStore();
    render(<ProfileSettings />);
    await settleProfile();

    const shortcuts = within(screen.getByRole("navigation", { name: "Your account" }));
    for (const [name, id] of [
      ["Your orders", "orders"],
      ["Favorites", "favorites"],
      ["Password and sign-in", "security"],
    ]) {
      expect(shortcuts.getByRole("link", { name })).toHaveAttribute("href", `#${id}`);
      expect(document.getElementById(id)).toHaveAttribute("tabindex", "-1");
    }
  });

  it("does not download the staff workspace for shoppers", async () => {
    mocks.store = customerStore();
    render(<ProfileSettings />);
    await settleProfile();

    expect(mocks.staffModuleLoaded).not.toHaveBeenCalled();
    expect(screen.queryByText("Staff workspace")).not.toBeInTheDocument();
  });

  it("loads the staff workspace on demand for staff accounts", async () => {
    mocks.store = customerStore({ is_staff: true });
    render(<ProfileSettings />);

    expect(await screen.findByRole("heading", { name: "Staff workspace" })).toBeInTheDocument();
    expect(mocks.staffModuleLoaded).toHaveBeenCalledTimes(1);
    expect(mocks.fetchOrders).not.toHaveBeenCalled();
  });
});

describe("public authentication", () => {
  beforeEach(() => {
    mocks.fetchOAuthProviders.mockResolvedValue([
      { id: "google", enabled: true },
      { id: "github", enabled: true },
      { id: "microsoft", enabled: false },
    ]);
    mocks.store = {
      hydrated: true,
      user: null,
      language: "EN",
      currency: "USD",
      city: "Tashkent",
      favorites: [],
      favoriteProducts: {},
      setUser: vi.fn(),
      setName: vi.fn(),
      showToast: vi.fn(),
    };
  });

  it.each(["login", "register"] as const)(
    "keeps normal %s and configured social sign-in without publishing demo credentials",
    async (initialMode) => {
      render(<ProfileSettings initialMode={initialMode} />);

      await waitFor(() =>
        expect(screen.getByRole("button", { name: /continue with google/i })).toBeEnabled(),
      );
      expect(screen.getByRole("button", { name: /continue with github/i })).toBeEnabled();
      expect(screen.getByLabelText(/^Email/)).toHaveValue("");
      expect(screen.getByLabelText(/^Password/)).toHaveValue("");
      expect(document.body).not.toHaveTextContent(/Demo accounts|demo12345/);
      expect(document.body).not.toHaveTextContent(/customer@example\.com|staff@example\.com/);
      if (initialMode === "register") {
        expect(screen.getByLabelText(/^Confirm password/)).toBeInTheDocument();
      }
    },
  );

  it("reveals the password only on request without submitting the login form", () => {
    render(<ProfileSettings initialMode="login" />);
    const field = screen.getByLabelText(/^Password/);
    expect(field).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it("submits the customer's own email and password through normal sign-in", async () => {
    const user = { id: 91, username: "Customer", email: "buyer@example.test" };
    mocks.login.mockResolvedValue(user);
    render(<ProfileSettings initialMode="login" />);

    fireEvent.change(screen.getByLabelText(/^Email/), {
      target: { value: "buyer@example.test" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/), {
      target: { value: "customer-selected-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(mocks.login).toHaveBeenCalledWith("buyer@example.test", "customer-selected-password"),
    );
    expect(mocks.store.setUser).toHaveBeenCalledWith(user);
    expect(mocks.push).toHaveBeenCalledWith("/");
  });

  it("announces a rejected sign-in and marks the credentials invalid", async () => {
    mocks.login.mockRejectedValue(
      new ApiError(401, { detail: "No active account found with the given credentials" }),
    );
    render(<ProfileSettings initialMode="login" />);

    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "wrong-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No active account found with the given credentials");
    for (const field of [screen.getByLabelText(/^Email/), screen.getByLabelText(/^Password/)]) {
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    }
  });

  it("explains a connection failure without mentioning the backend", async () => {
    mocks.login.mockRejectedValue(new OfflineError());
    render(<ProfileSettings initialMode="login" />);
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Check your internet connection");
    expect(alert).not.toHaveTextContent(/backend/i);
  });

  it("flags only the password fields when they do not match", async () => {
    render(<ProfileSettings initialMode="register" />);
    fireEvent.change(screen.getByLabelText(/^Username/), { target: { value: "Rose" } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "r@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "first-pass" } });
    fireEvent.change(screen.getByLabelText(/^Confirm password/), {
      target: { value: "second-pass" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The passwords don't match");
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/^Confirm password/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/^Email/)).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText(/^Password/)).toHaveFocus();
    expect(screen.getByLabelText(/^Password/)).toHaveAccessibleDescription(/At least 8 characters/);
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("says how long to wait after too many failed sign-ins, without blaming a field", async () => {
    mocks.login.mockRejectedValue(
      new ApiError(429, { code: "login_rate_limited", detail: "Too many failed attempts." }, 600),
    );
    render(<ProfileSettings initialMode="login" />);
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many sign-in attempts. Try again in 10 minutes.",
    );
    expect(screen.getByLabelText(/^Email/)).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText(/^Password/)).not.toHaveAttribute("aria-invalid");
  });

  it("asks to wait a few minutes when the server gives no wait time", async () => {
    mocks.login.mockRejectedValue(new ApiError(429, { code: "login_rate_limited" }));
    mocks.store.language = "RU";
    render(<ProfileSettings initialMode="login" />);
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: "password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.RU.account.loginRateLimitedSoon,
    );
  });

  it("words the wait in the interface language", async () => {
    mocks.login.mockRejectedValue(new ApiError(429, { code: "login_rate_limited" }, 45));
    mocks.store.language = "RU";
    render(<ProfileSettings initialMode="login" />);
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: "password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Слишком много попыток входа. Время ожидания: 45 секунд.",
    );
  });

  it("identifies input purposes for password managers and autofill", () => {
    const { unmount } = render(<ProfileSettings initialMode="login" />);
    expect(screen.getByLabelText(/^Email/)).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("autocomplete", "current-password");
    unmount();

    render(<ProfileSettings initialMode="register" />);
    expect(screen.getByLabelText(/^Username/)).toHaveAttribute("autocomplete", "nickname");
    expect(screen.getByLabelText(/^Email/)).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByLabelText(/^Confirm password/)).toHaveAttribute(
      "autocomplete",
      "new-password",
    );
    expect(screen.getByLabelText(/^Phone/)).toHaveAttribute("autocomplete", "tel");
  });

  it.each(["login", "register"] as const)(
    "keeps email and password full width in %s",
    (initialMode) => {
      render(<ProfileSettings initialMode={initialMode} />);
      const email = screen.getByLabelText(/^Email/);
      const password = screen.getByLabelText(/^Password/);
      expect(email.closest("form")).toHaveClass("grid-cols-1");
      expect(email).toHaveClass("w-full");
      expect(password).toHaveClass("w-full");
    },
  );
});

describe("profile details", () => {
  it("offers only the delivery cities the shop serves", async () => {
    mocks.fetchCities.mockResolvedValue([tashkent]);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    const select = screen.getByLabelText("Delivery city");
    await waitFor(() => expect(mocks.fetchCities).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        within(select)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["Tashkent"]),
    );
    expect(select).toHaveValue("Tashkent");
  });

  it("does not apply a city before it is saved, then saves the chosen city", async () => {
    const samarkand = { ...tashkent, id: 2, name: "Samarkand", slug: "samarkand" };
    mocks.fetchCities.mockResolvedValue([tashkent, samarkand]);
    mocks.updateProfile.mockImplementation(async (patch: Partial<AuthUser>) => ({
      ...customer,
      ...patch,
    }));
    mocks.store = customerStore();
    render(<ProfileSettings />);

    const select = screen.getByLabelText("Delivery city");
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(2));
    fireEvent.change(select, { target: { value: "Samarkand" } });
    expect(mocks.store.setCity).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ city: "Samarkand" }),
      ),
    );
    await waitFor(() => expect(mocks.store.setCity).toHaveBeenCalledWith("Samarkand"));
    expect(mocks.store.showToast).toHaveBeenCalledWith("Profile saved", { tone: "success" });
  });

  it("saves the city and language picked in the header after the page opened", async () => {
    const samarkand = { ...tashkent, id: 2, name: "Samarkand", slug: "samarkand" };
    mocks.fetchCities.mockResolvedValue([tashkent, samarkand]);
    mocks.updateProfile.mockImplementation(async (patch: Partial<AuthUser>) => ({
      ...customer,
      ...patch,
    }));
    mocks.store = customerStore();
    const { rerender } = render(<ProfileSettings />);
    await settleProfile();
    await waitFor(() =>
      expect(within(screen.getByLabelText("Delivery city")).getAllByRole("option")).toHaveLength(2),
    );

    // The header's city and language switches change the store while /profile is open.
    mocks.store = { ...mocks.store, city: "Samarkand", language: "RU" };
    rerender(<ProfileSettings />);
    // The form now speaks Russian too.
    expect(screen.getByLabelText(copy.RU.profile.city)).toHaveValue("Samarkand");
    expect(screen.getByLabelText(copy.RU.profile.language)).toHaveValue("RU");

    fireEvent.click(screen.getByRole("button", { name: copy.RU.profile.save }));
    await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalledTimes(1));
    expect(mocks.updateProfile.mock.calls[0][0]).toMatchObject({
      city: "Samarkand",
      language: "RU",
      currency: "USD",
    });
    await waitFor(() => expect(mocks.store.setLanguage).toHaveBeenCalledWith("RU"));
    expect(mocks.store.setLanguage).not.toHaveBeenCalledWith("EN");
    expect(mocks.store.setCity).not.toHaveBeenCalledWith("Tashkent");
  });

  it("lets a later header choice replace an unsaved choice in the form", async () => {
    mocks.updateProfile.mockImplementation(async (patch: Partial<AuthUser>) => ({
      ...customer,
      ...patch,
    }));
    mocks.store = customerStore();
    const { rerender } = render(<ProfileSettings />);
    await settleProfile();

    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "UZ" } });
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "UZS" } });
    // Then the header switches the language only.
    mocks.store = { ...mocks.store, language: "RU" };
    rerender(<ProfileSettings />);
    expect(screen.getByLabelText(copy.RU.profile.language)).toHaveValue("RU");
    expect(screen.getByLabelText(copy.RU.profile.currency)).toHaveValue("UZS");

    fireEvent.click(screen.getByRole("button", { name: copy.RU.profile.save }));
    await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalledTimes(1));
    expect(mocks.updateProfile.mock.calls[0][0]).toMatchObject({ language: "RU", currency: "UZS" });
  });

  it("keeps a header change made while the save was in flight", async () => {
    let finish!: (user: AuthUser) => void;
    mocks.updateProfile.mockReturnValue(new Promise<AuthUser>((resolve) => (finish = resolve)));
    mocks.store = customerStore();
    const { rerender } = render(<ProfileSettings />);
    await settleProfile();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalledTimes(1));
    mocks.store = { ...mocks.store, language: "UZ" };
    rerender(<ProfileSettings />);
    finish({ ...customer, language: "EN" });

    await waitFor(() => expect(mocks.store.setUser).toHaveBeenCalled());
    expect(mocks.store.setLanguage).not.toHaveBeenCalled();
    expect(screen.getByLabelText(copy.UZ.profile.language)).toHaveValue("UZ");
    // The confirmation is worded in the language the page keeps showing.
    expect(mocks.store.showToast).toHaveBeenCalledWith(copy.UZ.profile.saved, {
      tone: "success",
    });
  });

  it("flags a saved city the shop no longer serves and blocks saving it", async () => {
    mocks.fetchCities.mockResolvedValue([tashkent]);
    mocks.store = customerStore({ city: "Bukhara" }, { city: "Bukhara" });
    render(<ProfileSettings />);

    const select = screen.getByLabelText("Delivery city");
    await screen.findByText(/We don't deliver to Bukhara yet/);
    expect(select).toHaveAttribute("aria-invalid", "true");
    expect(within(select).getByRole("option", { name: "Bukhara (not available)" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a delivery city");
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("keeps the current city when the city list cannot load", async () => {
    mocks.fetchCities.mockRejectedValue(new OfflineError());
    mocks.updateProfile.mockResolvedValue(customer);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    await screen.findByText(/couldn't load the list of cities/);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalled());
    expect(mocks.updateProfile.mock.calls[0][0]).not.toHaveProperty("city");
  });

  it("announces a save error and ties it to the field it concerns", async () => {
    mocks.updateProfile.mockRejectedValue(
      new ApiError(400, { phone: ["Enter a valid phone number."] }),
    );
    mocks.store = customerStore();
    render(<ProfileSettings />);
    await waitFor(() => expect(mocks.fetchCities).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Enter a valid phone number.");
    const phone = screen.getByLabelText("Phone");
    expect(phone).toHaveAttribute("aria-invalid", "true");
    expect(phone).toHaveAttribute("aria-describedby", alert.id);
    expect(phone).toHaveAttribute("autocomplete", "tel");
    expect(screen.getByLabelText("Your name")).toHaveAttribute("autocomplete", "name");
    expect(screen.getByLabelText("Delivery address")).toHaveAttribute(
      "autocomplete",
      "street-address",
    );
  });

  it("uses plain language instead of developer notes", async () => {
    mocks.store = customerStore();
    render(<ProfileSettings />);
    await settleProfile();

    expect(document.body).not.toHaveTextContent(/\bAPI\b/);
    expect(document.body).not.toHaveTextContent(/saved on this device/i);
    expect(document.body).not.toHaveTextContent(/\$49/);
  });
});

describe("password and sessions", () => {
  it("keeps the shopper signed in after changing the password", async () => {
    mocks.changePassword.mockResolvedValue(undefined);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    const current = screen.getByLabelText("Current password");
    const next = screen.getByLabelText("New password");
    const confirm = screen.getByLabelText("Confirm new password");
    expect(current).toHaveAttribute("autocomplete", "current-password");
    expect(next).toHaveAttribute("autocomplete", "new-password");
    expect(confirm).toHaveAttribute("autocomplete", "new-password");

    fireEvent.change(current, { target: { value: "old-password" } });
    fireEvent.change(next, { target: { value: "new-password-1" } });
    fireEvent.change(confirm, { target: { value: "new-password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    await waitFor(() =>
      expect(mocks.changePassword).toHaveBeenCalledWith({
        old_password: "old-password",
        new_password: "new-password-1",
        new_password_confirm: "new-password-1",
      }),
    );
    await waitFor(() => expect(current).toHaveValue(""));
    expect(mocks.store.showToast).toHaveBeenCalledWith(
      "Password changed. Other devices are now signed out.",
      { tone: "success" },
    );
    expect(mocks.store.signOut).not.toHaveBeenCalled();
    expect(mocks.store.setUser).not.toHaveBeenCalledWith(null);
  });

  it("announces a wrong current password on that field", async () => {
    mocks.changePassword.mockRejectedValue(
      new ApiError(400, { old_password: ["Current password is incorrect."] }),
    );
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "nope" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-pass-1" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "new-pass-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Current password is incorrect.");
    expect(screen.getByLabelText("Current password")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("New password")).not.toHaveAttribute("aria-invalid");
  });

  it("does not offer a password change to accounts without a password", async () => {
    mocks.store = customerStore({
      has_password: false,
      social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
    });
    render(<ProfileSettings />);

    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    expect(screen.getByText(/You sign in with Google/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out of all devices" })).toBeInTheDocument();
  });

  it("signs out of all devices after confirmation", async () => {
    mocks.logoutEverywhere.mockResolvedValue(undefined);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(screen.getByRole("button", { name: "Sign out of all devices" }));
    expect(mocks.logoutEverywhere).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, sign out everywhere" }));

    await waitFor(() => expect(mocks.logoutEverywhere).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.store.setUser).toHaveBeenCalledWith(null));
    // The server now rejects every earlier access token at once.
    expect(mocks.store.showToast).toHaveBeenCalledWith("You're signed out on all devices.", {
      tone: "success",
    });
  });

  it("no longer says other devices stay signed in for an hour", () => {
    mocks.store = customerStore();
    const { unmount } = render(<ProfileSettings />);
    const explanation = screen.getByText(/Sign out of every browser and device/);
    expect(explanation).toHaveTextContent(/change it as well/);
    expect(document.body).not.toHaveTextContent(/within an hour/);
    unmount();

    mocks.store = customerStore({
      has_password: false,
      social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
    });
    render(<ProfileSettings />);
    expect(screen.getByText(/Sign out of every browser and device/)).not.toHaveTextContent(
      /password/,
    );
  });

  it("moves focus into the confirmation and back to the trigger on cancel", async () => {
    mocks.store = customerStore();
    render(<ProfileSettings />);

    const trigger = screen.getByRole("button", { name: "Sign out of all devices" });
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Yes, sign out everywhere" })).toHaveFocus(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Keep me signed in" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Sign out of all devices" })).toHaveFocus(),
    );
  });

  it("keeps focus on the confirmation while signing out is in progress", async () => {
    let fail!: (error: unknown) => void;
    mocks.logoutEverywhere.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(screen.getByRole("button", { name: "Sign out of all devices" }));
    const confirm = await screen.findByRole("button", { name: "Yes, sign out everywhere" });
    await waitFor(() => expect(confirm).toHaveFocus());
    fireEvent.click(confirm);

    const busy = await screen.findByRole("button", { name: "Signing out…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    fireEvent.click(busy);
    expect(mocks.logoutEverywhere).toHaveBeenCalledTimes(1);

    fail(new OfflineError());
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't sign you out");
  });

  it("keeps the session and explains when signing out everywhere fails", async () => {
    mocks.logoutEverywhere.mockRejectedValue(new OfflineError());
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(screen.getByRole("button", { name: "Sign out of all devices" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, sign out everywhere" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't sign you out everywhere",
    );
    expect(mocks.store.setUser).not.toHaveBeenCalled();
  });
});

describe("setting a first password", () => {
  const oauthOnly = {
    has_password: false,
    social_identities: [
      { provider: "google" as const, email: "c@gmail.test", email_verified: true },
    ],
  };

  function fillPasswords(first: string, second = first) {
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: first } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: second } });
    fireEvent.click(screen.getByRole("button", { name: "Set a password" }));
  }

  it("lets an account without a password set one and keeps it signed in", async () => {
    mocks.setAccountPassword.mockResolvedValue(undefined);
    mocks.store = customerStore(oauthOnly);
    render(<ProfileSettings />);

    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    expect(screen.getByLabelText("New password")).toHaveAttribute("autocomplete", "new-password");
    fillPasswords("a-long-new-password");

    await waitFor(() =>
      expect(mocks.setAccountPassword).toHaveBeenCalledWith("a-long-new-password"),
    );
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith(
        "Password set. Other devices are now signed out.",
        { tone: "success" },
      ),
    );
    expect(screen.getByRole("heading", { name: "Password and sign-in" })).toHaveFocus();
    expect(mocks.store.signOut).not.toHaveBeenCalled();
  });

  it("checks that both passwords match before asking the server", async () => {
    mocks.store = customerStore(oauthOnly);
    render(<ProfileSettings />);

    fillPasswords("a-long-new-password", "another-password");

    expect(await screen.findByRole("alert")).toHaveTextContent("The passwords don't match");
    expect(screen.getByLabelText("Confirm new password")).toHaveAttribute("aria-invalid", "true");
    expect(mocks.setAccountPassword).not.toHaveBeenCalled();
  });

  it("shows every reason the server rejected the password on that field", async () => {
    mocks.setAccountPassword.mockRejectedValue(
      new ApiError(400, {
        new_password: ["This password is too common.", "This password is entirely numeric."],
      }),
    );
    mocks.store = customerStore(oauthOnly);
    render(<ProfileSettings />);

    fillPasswords("12345678");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This password is too common. This password is entirely numeric.",
    );
    const field = screen.getByLabelText("New password");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field.getAttribute("aria-describedby")).toContain(alert.id);
  });

  it("offers to sign in again with the provider when the sign-in is too old", async () => {
    mocks.setAccountPassword.mockRejectedValue(
      new ApiError(403, { code: "reauthentication_required", detail: "Sign in again." }),
    );
    mocks.beginOAuthSignIn.mockResolvedValue(
      "https://api.example.test/api/auth/oauth/google/start/",
    );
    mocks.store = customerStore(oauthOnly);
    render(<ProfileSettings />);

    fillPasswords("a-long-new-password");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "For your security, sign in again before setting a password.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in again with Google" }));

    await waitFor(() =>
      expect(mocks.leaveFor).toHaveBeenCalledWith(
        "https://api.example.test/api/auth/oauth/google/start/",
      ),
    );
    expect(mocks.beginOAuthSignIn).toHaveBeenCalledWith("google", "/profile");
    expect(mocks.store.signOut).not.toHaveBeenCalled();
  });

  it("explains when this browser cannot start the provider sign-in", async () => {
    mocks.setAccountPassword.mockRejectedValue(
      new ApiError(403, { code: "reauthentication_required" }),
    );
    mocks.beginOAuthSignIn.mockRejectedValue(new Error("Allow site data and try again."));
    mocks.store = customerStore(oauthOnly);
    render(<ProfileSettings />);

    fillPasswords("a-long-new-password");
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again with Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Allow site data and try again.");
    expect(mocks.leaveFor).not.toHaveBeenCalled();
  });

  it("sends accounts without a linked provider to the sign-in page instead", async () => {
    mocks.setAccountPassword.mockRejectedValue(
      new ApiError(403, { code: "reauthentication_required" }),
    );
    mocks.store = customerStore({ has_password: false, social_identities: [] });
    render(<ProfileSettings />);

    fillPasswords("a-long-new-password");
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }));

    expect(mocks.store.signOut).toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledWith("/profile?mode=login");
  });

  it("says so when the account already has a password", async () => {
    mocks.setAccountPassword.mockRejectedValue(
      new ApiError(409, { code: "password_already_set", detail: "Already set." }),
    );
    mocks.store = customerStore(oauthOnly);
    render(<ProfileSettings />);

    fillPasswords("a-long-new-password");

    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith(
        "This account already has a password. You can change it here.",
        { tone: "info" },
      ),
    );
  });
});

describe("email confirmation", () => {
  it("prompts an unconfirmed account and sends a new link", async () => {
    mocks.requestEmailVerification.mockResolvedValue(undefined);
    mocks.store = customerStore({ email_verified: false });
    render(<ProfileSettings />);

    expect(screen.getByRole("heading", { name: "Confirm your email address" })).toBeInTheDocument();
    expect(screen.getByText(/customer@example\.test isn't confirmed yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send link again" }));

    expect(
      await screen.findByText(
        "We sent a new link to customer@example.test. It can take a few minutes to arrive.",
      ),
    ).toBeInTheDocument();
    expect(mocks.requestEmailVerification).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["confirmed", { email_verified: true }],
    ["not yet reported by the server", {}],
  ])("does not prompt an account whose email is %s", async (_name, overrides) => {
    mocks.store = customerStore(overrides);
    render(<ProfileSettings />);
    await settleProfile();

    expect(screen.queryByRole("button", { name: "Send link again" })).not.toBeInTheDocument();
  });

  it("confirms instead of sending when the address is already confirmed", async () => {
    mocks.requestEmailVerification.mockRejectedValue(
      new ApiError(409, { code: "already_verified", detail: "Already confirmed." }),
    );
    mocks.store = customerStore({ email_verified: false });
    render(<ProfileSettings />);

    fireEvent.click(screen.getByRole("button", { name: "Send link again" }));

    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith(
        "Your email address is already confirmed.",
        { tone: "success" },
      ),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [
      "email is not available",
      new ApiError(503, { code: "email_unavailable" }),
      "We can't send emails right now. Please try again later.",
    ],
    [
      "too many links were requested",
      new ApiError(429, { detail: "Request was throttled." }, 120),
      "You've asked for several links. Try again in 2 minutes.",
    ],
    [
      "the connection fails",
      new OfflineError(),
      "We couldn't send the link. Check your connection and try again.",
    ],
  ])("explains when %s", async (_name, error, message) => {
    mocks.requestEmailVerification.mockRejectedValue(error);
    mocks.store = customerStore({ email_verified: false });
    render(<ProfileSettings />);

    fireEvent.click(screen.getByRole("button", { name: "Send link again" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("sends one request while a send is in progress", async () => {
    let finish!: () => void;
    mocks.requestEmailVerification.mockReturnValue(
      new Promise<void>((resolve) => (finish = resolve)),
    );
    mocks.store = customerStore({ email_verified: false });
    render(<ProfileSettings />);

    fireEvent.click(screen.getByRole("button", { name: "Send link again" }));
    const busy = await screen.findByRole("button", { name: "Sending…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(busy);
    expect(mocks.requestEmailVerification).toHaveBeenCalledTimes(1);

    finish();
    expect(await screen.findByRole("button", { name: "Send link again" })).toBeInTheDocument();
  });
});

describe("connected accounts", () => {
  beforeEach(() => {
    mocks.fetchOAuthProviders.mockResolvedValue([
      { id: "google", enabled: true },
      { id: "github", enabled: false },
      { id: "microsoft", enabled: false },
    ]);
  });

  it("hides providers the shop has not configured", async () => {
    mocks.store = customerStore();
    render(<ProfileSettings />);

    expect(await screen.findByRole("button", { name: "Connect Google" })).toBeEnabled();
    expect(screen.queryByText("GitHub")).not.toBeInTheDocument();
    expect(screen.queryByText("Microsoft")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Not configured");
  });

  it("asks for the current password before connecting a provider", async () => {
    mocks.startOAuthLink.mockResolvedValue("https://accounts.example.test/authorize");
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect Google" }));
    const password = screen.getAllByLabelText("Current password")[1];
    expect(password).toHaveAttribute("autocomplete", "current-password");
    fireEvent.change(password, { target: { value: "my-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to Google" }));

    await waitFor(() => expect(mocks.startOAuthLink).toHaveBeenCalledWith("google", "my-password"));
    expect(mocks.leaveFor).toHaveBeenCalledWith("https://accounts.example.test/authorize");
  });

  it("explains a rejected password when connecting", async () => {
    mocks.startOAuthLink.mockRejectedValue(
      new ApiError(403, {
        code: "reauthentication_required",
        detail: "Confirm your current password to continue.",
      }),
    );
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect Google" }));
    const password = screen.getAllByLabelText("Current password")[1];
    fireEvent.change(password, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to Google" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That password isn't right");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(mocks.leaveFor).not.toHaveBeenCalled();
  });

  it("asks accounts without a password to sign in again when the sign-in is too old", async () => {
    mocks.startOAuthLink.mockRejectedValue(
      new ApiError(403, {
        code: "reauthentication_required",
        detail: "Please sign in again to continue.",
      }),
    );
    mocks.store = customerStore({
      has_password: false,
      social_identities: [{ provider: "github", email: "c@github.test", email_verified: true }],
    });
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect Google" }));
    await waitFor(() => expect(mocks.startOAuthLink).toHaveBeenCalledWith("google", undefined));
    expect(await screen.findByRole("alert")).toHaveTextContent("sign in again");

    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(mocks.store.signOut).toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledWith("/profile?mode=login");
  });

  it("disconnects a provider after the password is confirmed", async () => {
    mocks.unlinkOAuthProvider.mockResolvedValue(undefined);
    mocks.store = customerStore({
      social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
    });
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Google" }));
    fireEvent.change(screen.getAllByLabelText("Current password")[1], {
      target: { value: "my-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Google" }));

    await waitFor(() =>
      expect(mocks.unlinkOAuthProvider).toHaveBeenCalledWith("google", "my-password"),
    );
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("Google disconnected", {
        tone: "success",
      }),
    );
  });

  it("explains why the only sign-in method cannot be disconnected", async () => {
    mocks.unlinkOAuthProvider.mockRejectedValue(
      new ApiError(409, {
        code: "last_login_method",
        detail: "Connect another sign-in method before removing this one.",
      }),
    );
    mocks.store = customerStore({
      has_password: false,
      social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
    });
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Google" }));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Google" }));

    await waitFor(() =>
      expect(mocks.unlinkOAuthProvider).toHaveBeenCalledWith("google", undefined),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google is the only way you sign in. Connect another account before disconnecting it.",
    );
  });

  it("moves focus into the disconnect confirmation and back when it closes", async () => {
    mocks.store = customerStore({
      has_password: false,
      social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
    });
    render(<ProfileSettings />);

    const trigger = await screen.findByRole("button", { name: "Disconnect Google" });
    trigger.focus();
    fireEvent.click(trigger);
    // No password field to focus for this account: the confirm button takes focus.
    const confirm = screen.getByRole("button", { name: "Disconnect Google" });
    expect(confirm).toHaveAttribute("type", "submit");
    await waitFor(() => expect(confirm).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Disconnect Google" })).toHaveFocus(),
    );
    expect(screen.getByRole("button", { name: "Disconnect Google" })).toHaveAttribute(
      "type",
      "button",
    );
  });

  it("focuses the password field first when the account has a password", async () => {
    mocks.store = customerStore({
      social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
    });
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Google" }));
    await waitFor(() => expect(screen.getAllByLabelText("Current password")[1]).toHaveFocus());
  });
});

describe("order history", () => {
  const openPayment: ApiPaymentAttempt = {
    id: "p-1",
    order_id: 51,
    provider: "payme",
    amount: "520000",
    currency: "UZS",
    status: "pending",
    checkout_url: "https://checkout.example.test/pay",
    provider_reference: "",
    failure_code: "",
    failure_message: "",
    paid_at: null,
    created_at: "2026-12-05T10:00:00Z",
    updated_at: "2026-12-05T10:00:00Z",
  };

  it("keeps the latest language when an earlier order request finishes last", async () => {
    let resolveEnglish!: (orders: ApiOrder[]) => void;
    mocks.fetchOrders
      .mockReturnValueOnce(new Promise<ApiOrder[]>((resolve) => (resolveEnglish = resolve)))
      .mockResolvedValueOnce([order({ payment_status_display: "Ожидает оплаты" })]);
    mocks.store = customerStore();
    const view = render(<ProfileSettings />);
    await waitFor(() => expect(mocks.fetchOrders).toHaveBeenCalledTimes(1));

    mocks.store = { ...mocks.store, language: "RU" };
    view.rerender(<ProfileSettings />);
    expect(await screen.findByText("Ожидает оплаты")).toBeVisible();
    await act(async () => resolveEnglish([order({ payment_status_display: "Awaiting payment" })]));
    expect(screen.getByText("Ожидает оплаты")).toBeVisible();
    expect(screen.queryByText("Awaiting payment")).not.toBeInTheDocument();
  });

  it("starts a payment for an unpaid online order that never reached checkout", async () => {
    mocks.fetchOrders.mockResolvedValue([order({ latest_payment: null })]);
    mocks.initializePayment.mockResolvedValue(openPayment);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Continue payment" }));
    await waitFor(() =>
      expect(mocks.initializePayment).toHaveBeenCalledWith(51, "payme", expect.any(String)),
    );
    expect(mocks.leaveFor).toHaveBeenCalledWith("https://checkout.example.test/pay");
  });

  it("asks the server before reopening a checkout link it already knows", async () => {
    mocks.fetchOrders.mockResolvedValue([order({ latest_payment: openPayment })]);
    mocks.initializePayment.mockResolvedValue(openPayment);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Continue payment" }));
    await waitFor(() =>
      expect(mocks.leaveFor).toHaveBeenCalledWith("https://checkout.example.test/pay"),
    );
    expect(mocks.initializePayment).toHaveBeenCalledWith(51, "payme", expect.any(String));
  });

  it.each([
    ["EN", "Continue payment", "The delivery window for this order has ended."],
    ["RU", "Продолжить оплату", "Время доставки этого заказа уже прошло."],
    ["UZ", "To‘lovni davom ettirish", "Bu buyurtmaning yetkazish vaqti o‘tib ketgan."],
  ] as const)("explains in %s why a payment is refused", async (language, button, reason) => {
    // The open checkout link is still known, but the delivery window has ended.
    mocks.fetchOrders.mockResolvedValue([
      order({ id: 52 }),
      order({ id: 51, latest_payment: openPayment }),
    ]);
    mocks.initializePayment.mockRejectedValue(new ApiError(400, { order: reason }));
    mocks.store = customerStore({}, { language });
    render(<ProfileSettings />);

    const article = (await screen.findByRole("heading", { name: /51/ })).closest("article")!;
    fireEvent.click(within(article).getByRole("button", { name: button }));
    // Next to the order's own buttons, where the customer is looking.
    expect(await within(article).findByRole("alert")).toHaveTextContent(reason);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(mocks.leaveFor).not.toHaveBeenCalled();
  });

  it("does not offer to pay again for a refunded online order", async () => {
    mocks.fetchOrders.mockResolvedValue([
      order({
        id: 3,
        status: "preparing",
        status_display: "Preparing",
        payment_status: "refunded",
        payment_status_display: "Refunded",
        latest_payment: null,
      }),
      order({ id: 4 }),
    ]);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    await screen.findByRole("heading", { name: "Order #3" });
    const refunded = screen.getByRole("heading", { name: "Order #3" }).closest("article")!;
    expect(
      within(refunded).queryByRole("button", { name: "Continue payment" }),
    ).not.toBeInTheDocument();
    // The unpaid order next to it still offers payment, so the check is specific.
    const unpaid = screen.getByRole("heading", { name: "Order #4" }).closest("article")!;
    expect(within(unpaid).getByRole("button", { name: "Continue payment" })).toBeInTheDocument();
    expect(mocks.initializePayment).not.toHaveBeenCalled();
  });

  it("does not offer online payment for cash or cancelled orders", async () => {
    mocks.fetchOrders.mockResolvedValue([
      order({ id: 1, payment_method: "cash", payment_provider: "cash" }),
      order({ id: 2, status: "cancelled", status_display: "Cancelled" }),
    ]);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    await screen.findByRole("heading", { name: "Order #2" });
    expect(screen.queryByRole("button", { name: "Continue payment" })).not.toBeInTheDocument();
  });

  it("announces when orders cannot be loaded", async () => {
    mocks.fetchOrders.mockRejectedValue(new OfflineError());
    mocks.store = customerStore();
    render(<ProfileSettings />);

    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load your orders");
    expect(screen.queryByText("No orders yet")).not.toBeInTheDocument();
  });
});

describe("account pages in the interface language", () => {
  const placed = order({
    id: 51,
    status_display: "Оплачен",
    payment_status: "paid",
    payment_status_display: "Оплачен",
    paid_at: "2026-12-05T11:00:00Z",
    status_timeline: [
      { id: "pending", label: "Оформлен", active: false, completed: true },
      { id: "confirmed", label: "Подтверждён", active: true, completed: false },
    ],
    items: [
      {
        id: 1,
        product: 7,
        product_name: "Peonies",
        product_price: "20.00",
        quantity: 2,
        subtotal: "40.00",
      },
    ],
    delivery_fee: "3.00",
    discount_amount: "5.00",
    loyalty_points_earned: 4,
    gift_note: "Happy birthday",
    call_recipient_before_delivery: true,
    delivery_requires_confirmation: true,
    delivery_lat: "41.3",
    delivery_lng: "69.2",
  });
  const unpaid = order({ id: 52, delivery_date: null, created_at: "2026-11-30T10:00:00Z" });

  /** The one element whose own text is exactly the given text. */
  const textOf = (pattern: RegExp) =>
    screen.getByText(
      (_, element) => pattern.test(element?.textContent ?? "") && !element?.children.length,
    );

  it("writes English order dates in English, not in the browser's language", async () => {
    mocks.fetchOrders.mockResolvedValue([placed]);
    mocks.store = customerStore();
    render(<ProfileSettings />);

    expect(await screen.findByRole("heading", { name: "Order #51" })).toBeVisible();
    expect(textOf(/^Placed 5 Dec, \d{2}:\d{2}$/)).toBeVisible();
    expect(screen.getByText("6 Dec 2026")).toBeVisible();
    expect(textOf(/^Paid 5 Dec, \d{2}:\d{2}$/)).toBeVisible();
    expect(screen.getByText("1 order")).toBeVisible();
  });

  it("shows the order history in Russian with Russian dates and counts", async () => {
    mocks.fetchOrders.mockResolvedValue([placed, unpaid]);
    mocks.store = customerStore({}, { language: "RU" });
    render(<ProfileSettings />);

    expect(await screen.findByRole("heading", { name: "Заказ №51" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Ваши заказы" })).toBeVisible();
    expect(screen.getByText("2 заказа")).toBeVisible();
    expect(textOf(/^Оформлен 5 дек\., \d{2}:\d{2}$/)).toBeVisible();
    expect(screen.getByText("6 дек. 2026 г.")).toBeVisible();
    expect(screen.getByText("Дата не выбрана")).toBeVisible();
    expect(textOf(/^Оплачено 5 дек\., \d{2}:\d{2}$/)).toBeVisible();
    expect(screen.getByRole("list", { name: "Ход выполнения заказа" })).toHaveTextContent(
      "Оформлен, выполнено",
    );
    expect(screen.getAllByText("Товары: USD 40")).toHaveLength(2);
    expect(screen.getByText("Доставка: бесплатно")).toBeVisible();
    expect(screen.getByText("Доставка: USD 3")).toBeVisible();
    expect(screen.getByText("Скидка: −USD 5")).toBeVisible();
    expect(screen.getByText("Начислено бонусных баллов: 4")).toBeVisible();
    expect(screen.getByText("Записка к подарку: Happy birthday")).toBeVisible();
    expect(screen.getByText("Курьер позвонит получателю перед доставкой.")).toBeVisible();
    expect(
      screen.getByText("Мы свяжемся с вами, чтобы подтвердить доставку в эту зону."),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Показать на карте (откроется в новой вкладке)" }),
    ).toBeVisible();
    expect(screen.getAllByText("Получатель")).toHaveLength(2);
    expect(screen.getAllByText("Вы")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Продолжить оплату" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Отменить заказ №52" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Повторить заказ" })).toHaveLength(2);
    expect(document.body).not.toHaveTextContent(
      /Your orders|Order #|Placed|Recipient|Summary|Order again|Dec/,
    );
  });

  it("words order actions in Russian", async () => {
    mocks.fetchOrders.mockResolvedValue([unpaid]);
    // The cart already held other items: the toast counts only what the reorder added.
    mocks.repeatOrder.mockResolvedValue({
      cart: { total_items: 7 },
      added: [
        { product: "Roses", quantity: 1 },
        { product: "Tulips", quantity: 2 },
      ],
      skipped: ["x"],
    });
    mocks.cancelOrder.mockResolvedValue({ ...unpaid, status: "cancelled" });
    mocks.store = customerStore({}, { language: "RU" });
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Повторить заказ" }));
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith(
        "В корзину добавлено товаров: 3. Больше недоступно товаров: 1.",
        { tone: "warning" },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Отменить заказ №52" }));
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("Заказ №52 отменён", {
        tone: "success",
      }),
    );
  });

  it("says only what was unavailable when a reorder adds nothing", async () => {
    mocks.fetchOrders.mockResolvedValue([unpaid]);
    mocks.repeatOrder.mockResolvedValue({
      cart: { total_items: 4 },
      added: [],
      skipped: ["Roses", "Tulips"],
    });
    mocks.store = customerStore({}, { language: "EN" });
    render(<ProfileSettings />);

    fireEvent.click(await screen.findByRole("button", { name: "Order again" }));
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("2 item(s) are no longer available.", {
        tone: "warning",
      }),
    );
  });

  it("shows the order history in Uzbek with Uzbek dates", async () => {
    mocks.fetchOrders.mockResolvedValue([placed, unpaid]);
    mocks.repeatOrder.mockResolvedValue({
      cart: { total_items: 9 },
      added: [{ product: "Roses", quantity: 2 }],
      skipped: [],
    });
    mocks.store = customerStore({}, { language: "UZ" });
    render(<ProfileSettings />);

    expect(await screen.findByRole("heading", { name: "№51 buyurtma" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Buyurtmalaringiz" })).toBeVisible();
    expect(screen.getByText("2 ta buyurtma")).toBeVisible();
    expect(textOf(/^Berilgan vaqti: 5-dek, \d{2}:\d{2}$/)).toBeVisible();
    expect(screen.getByText("6-dek, 2026")).toBeVisible();
    expect(screen.getByText("Sana tanlanmagan")).toBeVisible();
    expect(screen.getByText("Yetkazishdan oldin qo‘ng‘iroq qilamiz.")).toBeVisible();
    expect(screen.getByText("Olingan bonus ballari: 4")).toBeVisible();
    expect(screen.getByRole("button", { name: "To‘lovni davom ettirish" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Buyurtmani bekor qilish №52" })).toBeVisible();

    fireEvent.click(screen.getAllByRole("button", { name: "Qayta buyurtma berish" })[0]);
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("Savatga 2 ta mahsulot qo‘shildi.", {
        tone: "success",
      }),
    );
    expect(document.body).not.toHaveTextContent(/Your orders|Order #|Placed|Dec|дек/);
  });

  it.each([
    ["RU", "Заказов пока нет", "Смотреть букеты", "Не удалось загрузить заказы."],
    [
      "UZ",
      "Hozircha buyurtmalar yo‘q",
      "Guldastalarni ko‘rish",
      "Buyurtmalaringizni yuklab bo‘lmadi.",
    ],
  ] as const)(
    "explains an empty or unavailable history in %s",
    async (language, empty, browse, failed) => {
      mocks.store = customerStore({}, { language });
      const { unmount } = render(<ProfileSettings />);
      expect(await screen.findByText(empty)).toBeVisible();
      expect(screen.getAllByRole("link", { name: browse }).length).toBeGreaterThan(0);
      unmount();

      mocks.fetchOrders.mockRejectedValue(new OfflineError());
      render(<ProfileSettings />);
      expect(await screen.findByRole("alert")).toHaveTextContent(failed);
    },
  );

  it("shows the account header, details, security and connected accounts in Russian", async () => {
    mocks.fetchOAuthProviders.mockResolvedValue([{ id: "google", enabled: true }]);
    mocks.store = customerStore({ loyalty_points: 3 }, { language: "RU" });
    render(<ProfileSettings />);

    expect(await screen.findByText("Заказов пока нет")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Здравствуйте, Customer");
    expect(screen.getByText("3 бонусных балла")).toBeVisible();
    expect(screen.getByRole("button", { name: "Выйти" })).toBeVisible();

    expect(screen.getByRole("heading", { name: "Ваши данные" })).toBeVisible();
    expect(screen.getByLabelText("Ваше имя")).toBeVisible();
    expect(screen.getByLabelText("Телефон")).toBeVisible();
    expect(screen.getByLabelText("Город доставки")).toBeVisible();
    expect(screen.getByLabelText("Язык")).toBeVisible();
    expect(screen.getByRole("option", { name: "Узбекский сум" })).toBeInTheDocument();
    expect(screen.getByLabelText("Адрес доставки")).toHaveAttribute(
      "placeholder",
      "Улица, дом, квартира",
    );
    expect(screen.getByLabelText("Пожелания для флористов (необязательно)")).toBeVisible();
    expect(screen.getByRole("button", { name: "Сохранить изменения" })).toBeVisible();

    expect(screen.getByRole("heading", { name: "Пароль и вход" })).toBeVisible();
    const passwordForm = screen.getByRole("form", { name: "Сменить пароль" });
    expect(within(passwordForm).getByLabelText("Текущий пароль")).toBeVisible();
    expect(within(passwordForm).getByLabelText("Новый пароль")).toBeVisible();
    expect(within(passwordForm).getByLabelText("Повторите новый пароль")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Выйти на всех устройствах" }));
    expect(screen.getByRole("button", { name: "Да, выйти везде" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Остаться в аккаунте" })).toBeVisible();

    expect(await screen.findByRole("heading", { name: "Связанные аккаунты" })).toBeVisible();
    expect(screen.getByText("Не подключён")).toBeVisible();
    expect(screen.getByRole("button", { name: "Подключить Google" })).toBeEnabled();

    expect(screen.getByRole("heading", { name: "Избранное" })).toBeVisible();
    expect(screen.getByText("В избранном пока пусто")).toBeVisible();
  });

  it("shows the account header, details, security and connected accounts in Uzbek", async () => {
    mocks.fetchOAuthProviders.mockResolvedValue([{ id: "google", enabled: true }]);
    mocks.store = customerStore({ loyalty_points: 1 }, { language: "UZ" });
    render(<ProfileSettings />);

    expect(await screen.findByText("Hozircha buyurtmalar yo‘q")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Salom, Customer");
    expect(screen.getByText("1 ta bonus ball")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Ma’lumotlaringiz" })).toBeVisible();
    expect(screen.getByLabelText("Yetkazib berish shahri")).toBeVisible();
    expect(screen.getByRole("option", { name: "O‘zbek so‘mi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "O‘zgarishlarni saqlash" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Parol va kirish" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Barcha qurilmalarda akkauntdan chiqish" }),
    ).toBeVisible();
    expect(await screen.findByRole("heading", { name: "Ulangan akkauntlar" })).toBeVisible();
    expect(screen.getByText("Ulanmagan")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Sevimlilar" })).toBeVisible();
    expect(screen.getByText("Hozircha sevimlilar yo‘q")).toBeVisible();
  });

  it("checks new passwords and confirms a save in Russian", async () => {
    mocks.updateProfile.mockResolvedValue({ ...customer, language: "RU" });
    mocks.store = customerStore({}, { language: "RU" });
    render(<ProfileSettings />);
    await screen.findByText("Заказов пока нет");

    const form = screen.getByRole("form", { name: "Сменить пароль" });
    fireEvent.change(within(form).getByLabelText("Текущий пароль"), {
      target: { value: "old-password" },
    });
    fireEvent.change(within(form).getByLabelText("Новый пароль"), {
      target: { value: "new-password-1" },
    });
    fireEvent.change(within(form).getByLabelText("Повторите новый пароль"), {
      target: { value: "new-password-2" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Сменить пароль" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Новые пароли не совпадают. Введите один и тот же пароль в оба поля.",
    );
    expect(mocks.changePassword).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Сохранить изменения" }));
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("Профиль сохранён", { tone: "success" }),
    );
  });

  it("explains a provider that cannot be disconnected in Uzbek", async () => {
    mocks.unlinkOAuthProvider.mockRejectedValue(
      new ApiError(409, { code: "last_login_method", detail: "Server text." }),
    );
    mocks.store = customerStore(
      {
        has_password: false,
        social_identities: [{ provider: "google", email: "c@gmail.test", email_verified: true }],
      },
      { language: "UZ" },
    );
    render(<ProfileSettings />);

    expect(
      await screen.findByText("Siz Google orqali kirasiz. Bu akkauntda parol yo‘q."),
    ).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Uzish Google" }));
    expect(
      screen.getByText("Google akkaunti uzilsinmi? Endi u orqali kira olmaysiz."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Google akkauntini uzish" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google — yagona kirish usulingiz. Uni uzishdan oldin boshqa akkauntni ulang.",
    );
  });

  it.each([
    [1, "1 сохранённый букет больше не продаётся."],
    [3, "3 сохранённых букета больше не продаются."],
    [5, "5 сохранённых букетов больше не продаются."],
  ])("counts %i favorite(s) no longer sold with Russian plural forms", async (count, message) => {
    mocks.store = customerStore({}, { language: "RU" });
    mocks.store.favorites = Array.from({ length: count }, (_, index) => `gone-${index}`);
    mocks.fetchProduct.mockRejectedValue(new ApiError(404, { detail: "Not found." }));
    render(<ProfileSettings />);

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByRole("button", { name: "Убрать из избранного" })).toBeVisible();
  });

  it.each([
    ["RU", "Не удалось загрузить 2 сохранённых букета.", "Попробовать ещё раз"],
    ["UZ", "2 ta saqlangan guldastani yuklab bo‘lmadi.", "Qayta urinish"],
  ] as const)(
    "offers a retry for favorites that did not load in %s",
    async (language, message, retry) => {
      mocks.store = customerStore({}, { language });
      mocks.store.favorites = ["a", "b"];
      mocks.fetchProduct.mockRejectedValue(new OfflineError());
      render(<ProfileSettings />);

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(message);
      expect(within(alert).getByRole("button", { name: retry })).toBeVisible();
    },
  );

  it.each([
    ["RU", "Загружаем ваш аккаунт…"],
    ["UZ", "Akkauntingiz yuklanmoqda…"],
  ] as const)("announces loading the account in %s", (language, status) => {
    mocks.store = customerStore({}, { hydrated: false, user: null, language });
    render(<ProfileSettings />);
    expect(screen.getByRole("status")).toHaveTextContent(status);
  });
});
