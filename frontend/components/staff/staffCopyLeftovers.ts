import type { Language } from "@/lib/types";
import { staffCopy } from "./staffCopy";

const flatten = (value: unknown): string[] =>
  typeof value === "string" ? [value] : Object.values(value as object).flatMap(flatten);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `part` is in `text` as whole words: "Staff" is not in "Staffer". */
const hasWords = (text: string, part: string) =>
  new RegExp(`(^|[^\\p{L}])${escape(part)}($|[^\\p{L}])`, "u").test(text);

/**
 * Test helper: English staff text still on a page shown in `language`, in its
 * text, screen-reader text, labels and placeholders. Words the translation uses
 * itself (such as "Email") are not counted.
 */
export function staffEnglishLeftovers(language: Language, root: Element = document.body) {
  const translated = flatten(staffCopy[language]).join("\n");
  const english = flatten(staffCopy.EN)
    .flatMap((text) => text.split(/\{\w+\}/))
    .map((part) => part.replace(/^[\s,.:;·#()–—-]+|[\s,.:;·#()–—-]+$/g, ""))
    .filter((part) => part.length >= 4 && !hasWords(translated, part));

  const texts: string[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) texts.push(walker.currentNode.textContent ?? "");
  for (const element of root.querySelectorAll("[aria-label], [placeholder], [title], [alt]")) {
    for (const name of ["aria-label", "placeholder", "title", "alt"]) {
      texts.push(element.getAttribute(name) ?? "");
    }
  }
  const page = texts.join("\n");
  return [...new Set(english.filter((part) => hasWords(page, part)))];
}
