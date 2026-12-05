"use client";

import { useRef, useState } from "react";
import { validatePromoCode } from "@/lib/api";

interface PromoQuote {
  code: string;
  subtotal: string;
  discount: number;
}

/**
 * Promo code entry. A quote only counts while both the code and the cart
 * subtotal it was validated against are unchanged.
 */
export function usePromoCode(subtotal: string) {
  const [code, setCode] = useState("");
  const [quote, setQuote] = useState<PromoQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const valid = quote !== null && quote.code === code.trim() && quote.subtotal === subtotal;

  function change(next: string) {
    setCode(next);
    setQuote(null);
  }

  async function apply(): Promise<{ ok: true } | { ok: false; error: unknown }> {
    if (loadingRef.current) return { ok: true };
    const trimmed = code.trim();
    if (!trimmed) {
      setQuote(null);
      return { ok: true };
    }
    try {
      loadingRef.current = true;
      setLoading(true);
      const result = await validatePromoCode({ code: trimmed, subtotal });
      setCode(result.code);
      setQuote({ code: result.code, subtotal, discount: Number(result.discount_amount) });
      return { ok: true };
    } catch (error) {
      setQuote(null);
      return { ok: false, error };
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  return {
    code,
    trimmed: code.trim(),
    change,
    apply,
    loading,
    discount: valid ? quote.discount : 0,
    appliedCode: valid ? quote.code : null,
    /** A typed code that has not been applied to the current cart yet. */
    unapplied: loading || (code.trim() !== "" && !valid),
    discardQuote: () => setQuote(null),
  };
}
