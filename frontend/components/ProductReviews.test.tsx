// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  deleteMyReview,
  fetchProductReviewsPage,
  fetchProductSocial,
  submitReview,
  type ProductReview,
  type ProductSocial,
} from "@/lib/api";
import ProductReviews from "./ProductReviews";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchProductSocial: vi.fn(),
  fetchProductReviewsPage: vi.fn(),
  submitReview: vi.fn(),
  deleteMyReview: vi.fn(),
}));

const store = vi.hoisted(() => ({
  user: { id: 1 } as { id: number } | null,
  showToast: vi.fn(),
}));
vi.mock("@/lib/store", () => ({
  useStore: () => ({ user: store.user, language: "EN", showToast: store.showToast }),
}));

function review(id: number, rating = 4, body = `Review ${id}`): ProductReview {
  return {
    id,
    author: `Customer ${id}`,
    rating,
    body,
    created_at: "2026-11-20T10:00:00Z",
    is_mine: false,
  };
}

function summary(overrides: Partial<ProductSocial> = {}): ProductSocial {
  return {
    product: "rose",
    rating_average: 4.2,
    rating_count: 1,
    my_review: null,
    canReview: true,
    reviews: [review(1, 2, "meh")],
    reviewsNextPage: null,
    ...overrides,
  };
}

describe("product reviews", () => {
  afterEach(() => {
    cleanup();
    vi.mocked(fetchProductSocial).mockReset();
    vi.mocked(fetchProductReviewsPage).mockReset();
    vi.mocked(submitReview).mockReset();
    vi.mocked(deleteMyReview).mockReset();
    store.user = { id: 1 };
  });

  it("gives every rating a text alternative", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(summary());
    render(<ProductReviews productId="rose" />);

    const item = (await screen.findByText("meh")).closest("li") as HTMLElement;
    expect(within(item).getByRole("img", { name: "Rated 2 out of 5" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Rated 4.2 out of 5" })).toBeInTheDocument();
    expect(screen.getByText("1 review")).toBeInTheDocument();
  });

  it("explains to customers without a delivered order why they cannot review", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(summary({ canReview: false }));
    render(<ProductReviews productId="rose" />);

    expect(screen.queryByRole("button", { name: "Post review" })).not.toBeInTheDocument();
    expect(
      await screen.findByText(
        "You can leave a review after your order with these flowers is delivered.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Post review" })).not.toBeInTheDocument();
    expect(screen.queryByText("Sign in to leave a review.")).not.toBeInTheDocument();
  });

  it("keeps focus in the section when deleting a review removes the form", async () => {
    const mine = { rating: 3, body: "Written before the rule" };
    vi.mocked(fetchProductSocial).mockResolvedValue(summary({ my_review: mine }));
    vi.mocked(deleteMyReview).mockResolvedValue(summary({ canReview: false }));
    render(<ProductReviews productId="rose" />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("heading", { name: "Reviews & ratings" })).toHaveFocus();
  });

  it("offers a labelled star radio group and a labelled, limited review field", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(summary());
    render(<ProductReviews productId="rose" />);

    const group = await screen.findByRole("radiogroup", { name: "Your rating" });
    const four = within(group).getByRole("radio", { name: "4 out of 5" });
    fireEvent.click(four);
    expect(four).toBeChecked();
    expect(within(group).getByRole("radio", { name: "3 out of 5" })).not.toBeChecked();

    const field = screen.getByRole("textbox", { name: "Your review (optional)" });
    expect(field).toHaveAttribute("maxLength", "2000");
    fireEvent.change(field, { target: { value: "Lovely" } });
    expect(field).toHaveAccessibleDescription("6 of 2000 characters");
  });

  it("reports a missing rating inline and moves focus to the stars", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(summary());
    render(<ProductReviews productId="rose" />);

    fireEvent.click(await screen.findByRole("button", { name: "Post review" }));

    const group = screen.getByRole("radiogroup", { name: "Your rating" });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a star rating before posting.");
    expect(group).toHaveAttribute("aria-invalid", "true");
    expect(group).toHaveAccessibleDescription("Choose a star rating before posting.");
    expect(within(group).getByRole("radio", { name: "1 out of 5" })).toHaveFocus();
    expect(submitReview).not.toHaveBeenCalled();
  });

  it("shows the server's length error on the review field", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(summary());
    vi.mocked(submitReview).mockRejectedValue(
      new ApiError(400, { body: ["Ensure this field has no more than 2000 characters."] }),
    );
    render(<ProductReviews productId="rose" />);

    fireEvent.click(await screen.findByRole("radio", { name: "5 out of 5" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Your review (optional)" }), {
      target: { value: "Too long" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Post review" }));

    const field = screen.getByRole("textbox", { name: "Your review (optional)" });
    await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
    expect(field).toHaveAccessibleDescription(
      "8 of 2000 characters Ensure this field has no more than 2000 characters.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Ensure this field has no more than 2000 characters.",
    );
  });

  it("loads older reviews on request and counts them against the total", async () => {
    const firstPage = Array.from({ length: 10 }, (_, index) => review(30 - index));
    vi.mocked(fetchProductSocial).mockResolvedValue(
      summary({ rating_count: 23, reviews: firstPage, reviewsNextPage: 2 }),
    );
    vi.mocked(fetchProductReviewsPage)
      // A review posted meanwhile shifts the page by one: review 21 repeats.
      .mockResolvedValueOnce({
        results: Array.from({ length: 10 }, (_, index) => review(21 - index)),
        next: "http://api.test/api/reviews/products/rose/reviews/?page=3",
        count: 24,
      })
      .mockResolvedValueOnce({
        results: [review(11), review(10), review(9)],
        next: null,
        count: 24,
      });
    render(<ProductReviews productId="rose" />);

    expect(await screen.findByText("Showing 10 of 23")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more reviews" }));

    expect(await screen.findByText("Showing 19 of 23")).toBeInTheDocument();
    expect(fetchProductReviewsPage).toHaveBeenLastCalledWith("rose", 2);
    expect(screen.getAllByText("Customer 21")).toHaveLength(1);
    expect(screen.getByText("Customer 20").closest("li")).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Show more reviews" }));
    expect(await screen.findByText("Showing 22 of 23")).toBeInTheDocument();
    expect(fetchProductReviewsPage).toHaveBeenLastCalledWith("rose", 3);
    expect(screen.queryByRole("button", { name: "Show more reviews" })).not.toBeInTheDocument();
  });

  it("keeps the button and explains when older reviews fail to load", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(
      summary({ rating_count: 12, reviews: [review(2)], reviewsNextPage: 2 }),
    );
    vi.mocked(fetchProductReviewsPage).mockRejectedValue(new ApiError(503, {}));
    render(<ProductReviews productId="rose" />);

    fireEvent.click(await screen.findByRole("button", { name: "Show more reviews" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load more reviews. Try again.",
    );
    expect(screen.getByRole("button", { name: "Show more reviews" })).toBeEnabled();
  });

  it("does not claim there are no reviews when they could not be loaded", async () => {
    vi.mocked(fetchProductSocial)
      .mockRejectedValueOnce(new ApiError(503, { detail: "down" }))
      .mockResolvedValueOnce(summary({ rating_count: 14, reviews: [review(3)] }));
    render(<ProductReviews productId="rose" />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Something went wrong");
    expect(screen.getByText("Ratings are unavailable right now.")).toBeInTheDocument();
    expect(screen.queryByText(/No reviews yet/)).not.toBeInTheDocument();

    // "Try again" is replaced by the loading state; focus moves to the section heading.
    const retry = within(alert).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    expect(screen.getByRole("heading", { name: "Reviews & ratings" })).toHaveFocus();
    expect(await screen.findByText("14 reviews")).toBeInTheDocument();
  });

  it("announces the empty review state once after a successful load", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(
      summary({ rating_average: null, rating_count: 0, reviews: [] }),
    );
    render(<ProductReviews productId="rose" />);

    expect(await screen.findByText("No reviews yet.")).toHaveAttribute("role", "status");
    expect(screen.queryByText("Ratings are unavailable right now.")).not.toBeInTheDocument();
  });

  it("confirms a posted review with a success notice", async () => {
    vi.mocked(fetchProductSocial).mockResolvedValue(summary());
    vi.mocked(submitReview).mockResolvedValue(
      summary({ my_review: { rating: 5, body: "Lovely" }, rating_count: 2 }),
    );
    render(<ProductReviews productId="rose" />);

    const group = await screen.findByRole("radiogroup", { name: "Your rating" });
    fireEvent.click(within(group).getByRole("radio", { name: "5 out of 5" }));
    fireEvent.click(screen.getByRole("button", { name: "Post review" }));

    await waitFor(() =>
      expect(store.showToast).toHaveBeenCalledWith("Review posted", { tone: "success" }),
    );
  });
});
