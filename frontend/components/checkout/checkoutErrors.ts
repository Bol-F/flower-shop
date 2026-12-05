import { ApiError } from "@/lib/api";

export type CheckoutField =
  | "address"
  | "phone"
  | "recipientName"
  | "recipientPhone"
  | "date"
  | "time"
  | "zone"
  | "payment"
  | "promo";

/** A message shown in the checkout alert, plus the fields it is about. */
export interface CheckoutError {
  text: string;
  fields: CheckoutField[];
}

export const CHECKOUT_ERROR_ID = "checkout-error";

const SERVER_FIELDS: Record<string, CheckoutField> = {
  delivery_address: "address",
  shipping_address: "address",
  phone: "phone",
  recipient_name: "recipientName",
  recipient_phone: "recipientPhone",
  delivery_date: "date",
  delivery_time_slot: "time",
  delivery_zone_id: "zone",
  payment_method: "payment",
  promo_code: "promo",
};

// Bare-list server errors arrive as `detail` ("Only 1 item(s) available...",
// "Your cart is empty."); the others name cart contents, not form fields.
const CART_CONFLICT_KEYS = ["detail", "cart", "items", "quantity"];

/**
 * True when the order failed because the server cart no longer matches what
 * the shopper sees (stock, availability, price or an already-placed order),
 * so the cart has to be reloaded before another attempt.
 */
export function isCartConflict(error: unknown): error is ApiError {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 409) return "checkout_quote" in error.details;
  return error.status === 400 && CART_CONFLICT_KEYS.some((key) => key in error.details);
}

/** Form fields named by a DRF field-error body. */
export function serverErrorFields(error: unknown): CheckoutField[] {
  if (!(error instanceof ApiError) || error.status !== 400) return [];
  const fields = Object.keys(error.details)
    .map((key) => SERVER_FIELDS[key])
    .filter((field): field is CheckoutField => Boolean(field));
  return [...new Set(fields)];
}
