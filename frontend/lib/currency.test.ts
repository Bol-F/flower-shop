import { describe, expect, it } from "vitest";
import { formatPrice, toUzs } from "./currency";

describe("payment amount display", () => {
  it("uses the backend conversion rate without rounding to thousands", () => {
    expect(toUzs(42, 12650)).toBe(531300);
    expect(formatPrice(42, "UZS", 12650)).toBe("531 300 so‘m");
    expect(formatPrice(42, "UZS", 12750.5)).toBe("535 521 so‘m");
  });

  it("names the so‘m in the interface language", () => {
    expect(formatPrice(42, "UZS", 12650, "RU")).toBe("531 300 сум");
    expect(formatPrice(42, "UZS", 12650, "UZ")).toBe("531 300 so‘m");
    expect(formatPrice(42, "UZS", 12650, "EN")).toBe("531 300 so‘m");
    // Dollar prices read the same in every language.
    expect(formatPrice(42.5, "USD", 12650, "RU")).toBe("$42.5");
  });

  it("preserves cents in the catalog price unit", () => {
    expect(formatPrice(42.5, "USD")).toBe("$42.5");
  });
});
