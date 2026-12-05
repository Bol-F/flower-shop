import type { ApiPaymentOption } from "@/lib/api";
import { copy, fill } from "@/lib/i18n";
import type { Language } from "@/lib/types";

export { fill };

export type CartCopy = (typeof copy)[Language]["cart"];
export type CheckoutCopy = (typeof copy)[Language]["checkout"];
export type MapCopy = CheckoutCopy["map"];
export type ConfirmationCopy = CheckoutCopy["confirmation"];

const PLURAL_LOCALES: Record<Language, string> = { EN: "en", RU: "ru", UZ: "uz" };

/** "1 item" / "2 items", with Russian one/few/many forms. */
export function itemCount(language: Language, count: number, forms: CartCopy["items"]): string {
  const rule = new Intl.PluralRules(PLURAL_LOCALES[language]).select(count);
  const template = rule === "one" || rule === "few" || rule === "many" ? forms[rule] : forms.other;
  return fill(template, { count });
}

export function checkoutCopy(language: Language) {
  return { cart: copy[language].cart, checkout: copy[language].checkout };
}

const PROVIDER_NAMES = { payme: "Payme", click: "Click", test: "Test", cash: "Cash" } as const;

export function providerName(provider: string): string {
  return PROVIDER_NAMES[provider as keyof typeof PROVIDER_NAMES] ?? provider;
}

/** Shopper-facing name and detail for a payment option, in the chosen language. */
export function paymentOptionText(option: ApiPaymentOption, text: CheckoutCopy) {
  // Widened so a provider added on the server later still shows its own label.
  const provider: string = option.provider;
  switch (provider) {
    case "cash":
      return { label: text.cashLabel, detail: text.cashDetail };
    case "test":
      return { label: text.cardLabel, detail: text.testCardDetail };
    case "payme":
    case "click":
      return {
        label: text.cardLabel,
        detail: fill(text.providerCardDetail, { provider: providerName(provider) }),
      };
    default:
      return { label: option.label, detail: option.detail };
  }
}
