"use client";

import BotanicalIcon from "./BotanicalIcon";
import { ArrowRightIcon, CloseIcon } from "./icons";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ApiError,
  apiErrorMessage,
  fetchAssistantCapabilities,
  fetchMyMessagesPage,
  sendSupportMessage,
  type AuthUser,
  type Paged,
  type SupportMessage,
} from "@/lib/api";
import { copy, formatShortDate } from "@/lib/i18n";
import { subscribeAccountPoll } from "@/lib/polling";
import { useStore } from "@/lib/store";
import { OPEN_SUPPORT_CHAT_EVENT, SUPPORT_TELEGRAM_URL } from "@/lib/support";
import type { Language } from "@/lib/types";

const text = {
  EN: {
    title: "Support service",
    subtitle: "Questions about your order or delivery?",
    loginText: "Sign in to write to support.",
    login: "Sign in",
    telegram: "or message us on Telegram: @Bol_F",
    placeholder: "Write your message...",
    send: "Send",
    empty: "Write your first question. We will answer here.",
    earlier: "Show earlier messages",
    staff: "Staff accounts answer customers from the admin chat.",
    admin: "Open admin chat",
    offline: "Support chat isn't available right now. Check your connection and try again.",
    failed: "Could not send the message.",
    sent: "Message sent. Support will reply here.",
    help: "Help",
    close: "Close",
  },
  RU: {
    title: "Служба поддержки",
    subtitle: "Есть вопросы о заказе или доставке?",
    loginText: "Войдите, чтобы написать в поддержку.",
    login: "Войти",
    telegram: "или напишите нам в Telegram: @Bol_F",
    placeholder: "Напишите сообщение...",
    send: "Отправить",
    empty: "Напишите первый вопрос. Ответ появится здесь.",
    earlier: "Показать предыдущие сообщения",
    staff: "Сотрудники отвечают клиентам в админ-чате.",
    admin: "Открыть админ-чат",
    offline: "Чат поддержки сейчас недоступен. Проверьте интернет и попробуйте ещё раз.",
    failed: "Не удалось отправить сообщение.",
    sent: "Сообщение отправлено. Поддержка ответит здесь.",
    help: "Помощь",
    close: "Закрыть",
  },
  UZ: {
    title: "Yordam xizmati",
    subtitle: "Buyurtma yoki yetkazib berish haqida savolingiz bormi?",
    loginText: "Yordam xizmatiga yozish uchun tizimga kiring.",
    login: "Kirish",
    telegram: "yoki bizga Telegram orqali yozing: @Bol_F",
    placeholder: "Xabaringizni yozing...",
    send: "Yuborish",
    empty: "Birinchi savolingizni yozing. Javob shu yerda chiqadi.",
    earlier: "Oldingi xabarlarni ko‘rsatish",
    staff: "Xodimlar mijozlarga admin chatdan javob beradi.",
    admin: "Admin chatni ochish",
    offline: "Yordam chati hozir ishlamayapti. Internet aloqasini tekshirib, qayta urinib ko‘ring.",
    failed: "Xabar yuborilmadi.",
    sent: "Xabar yuborildi. Yordam javobi shu yerda chiqadi.",
    help: "Yordam",
    close: "Yopish",
  },
} as const;

/** Most pages one poll or "show earlier" click follows before stopping. */
const MAX_PAGES_PER_FETCH = 5;

type Paging = { page: number; total: number; done: boolean };

function timeLabel(value: string | null, language: Language) {
  if (!value) return "";
  return formatShortDate(new Date(value), language, "time");
}

function mergeById(current: SupportMessage[], incoming: SupportMessage[]) {
  if (incoming.length === 0) return current;
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()];
}

function chronological(a: SupportMessage, b: SupportMessage) {
  return new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id - b.id;
}

/**
 * Newest page of the thread. When none of it is already on screen (the tab slept
 * through a burst of replies), keep reading until the pages meet what is shown.
 */
async function fetchLatest(known: ReadonlySet<number>, isCancelled: () => boolean) {
  let data = await fetchMyMessagesPage();
  const results = [...data.results];
  const total = data.count;
  for (let page = 2; page <= MAX_PAGES_PER_FETCH; page++) {
    if (known.size === 0 || !data.next || data.results.some(({ id }) => known.has(id))) break;
    if (isCancelled()) return null;
    data = await fetchMyMessagesPage(page);
    results.push(...data.results);
  }
  return { results, total };
}

/** Next older pages, stopping at the first page that adds something new. */
async function fetchOlder(paging: Paging, known: ReadonlySet<number>) {
  const results: SupportMessage[] = [];
  let next = paging;
  for (let step = 0; step < MAX_PAGES_PER_FETCH; step++) {
    const page = next.page + 1;
    let data: Paged<SupportMessage>;
    try {
      data = await fetchMyMessagesPage(page);
    } catch (err) {
      // The thread shrank since the count was read; there is nothing older.
      if (err instanceof ApiError && err.status === 404) {
        return { results, paging: { ...next, done: true } };
      }
      throw err;
    }
    results.push(...data.results);
    next = { page, total: data.count, done: data.next === null };
    if (next.done || data.results.some(({ id }) => !known.has(id))) break;
  }
  return { results, paging: next };
}

/**
 * Where the chat widget is shown: not in the account or staff areas, which have
 * their own support views, and not to staff. Elsewhere it can be opened with
 * openSupportChat(), e.g. from the footer.
 */
export function supportChatAvailable(
  pathname: string | null,
  user: Pick<AuthUser, "is_staff"> | null,
  hydrated: boolean,
): boolean {
  return !(
    pathname?.startsWith("/profile") ||
    pathname?.startsWith("/admin") ||
    (hydrated && user?.is_staff)
  );
}

interface SupportChatProps {
  /** The mobile menu shares the chat's place under the header, so only one is open. */
  menuOpen?: boolean;
  onOpen?: () => void;
}

/**
 * Support history is private to one account. Keying the widget on the account
 * drops every message, draft and error the moment the account changes, and any
 * response still in flight for the previous account lands on an unmounted tree.
 */
export default function SupportChat(props: SupportChatProps) {
  const { user } = useStore();
  return <SupportChatWidget key={user ? `user-${user.id}` : "guest"} {...props} />;
}

function SupportChatWidget({ menuOpen = false, onOpen }: SupportChatProps) {
  const { user, hydrated, language } = useStore();
  const pathname = usePathname();
  const t = text[language];
  const labels = copy[language].supportChat;
  const hidden = !supportChatAvailable(pathname, user, hydrated);
  const customerId = hydrated && user && !user.is_staff ? user.id : null;
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [paging, setPaging] = useState<Paging>({ page: 1, total: 0, done: false });
  const [body, setBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [assistantEnabled, setAssistantEnabled] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);
  const knownIdsRef = useRef<ReadonlySet<number>>(new Set());
  const panelRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // Where focus goes back to when a chat opened from elsewhere closes.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const panelId = useId();
  const titleId = useId();

  if (menuOpen && open) setOpen(false);

  useEffect(() => {
    knownIdsRef.current = new Set(messages.map((message) => message.id));
  }, [messages]);

  useEffect(() => {
    // Hidden here (staff, /profile, /admin): leave the event for the caller's fallback.
    if (hidden) return;
    const openFromElsewhere = (event: Event) => {
      event.preventDefault();
      const opener = document.activeElement;
      returnFocusRef.current =
        opener instanceof HTMLElement && opener !== document.body ? opener : null;
      onOpen?.();
      setOpen(true);
      // Keyboard users land in the chat rather than at the link they used.
      setFocusRequest((count) => count + 1);
    };
    window.addEventListener(OPEN_SUPPORT_CHAT_EVENT, openFromElsewhere);
    return () => window.removeEventListener(OPEN_SUPPORT_CHAT_EVENT, openFromElsewhere);
  }, [hidden, onOpen]);

  useEffect(() => {
    if (focusRequest === 0) return;
    (bodyInputRef.current ?? panelRef.current)?.focus();
  }, [focusRequest]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchAssistantCapabilities().then(
      (result) => {
        if (active) setAssistantEnabled(result.enabled);
      },
      () => {
        if (active) setAssistantEnabled(false);
      },
    );
    return () => {
      active = false;
    };
  }, [open]);

  const orderedMessages = useMemo(() => [...messages].sort(chronological), [messages]);
  const newestId = orderedMessages.at(-1)?.id;
  const hasOlder = !paging.done && messages.length < paging.total;

  useEffect(() => {
    if (!open || hidden || customerId === null) return;

    let cancelled = false;
    let inFlight = false;
    async function loadLatest(showSpinner = false) {
      if (inFlight) return;
      inFlight = true;
      try {
        if (showSpinner) setLoading(true);
        const latest = await fetchLatest(knownIdsRef.current, () => cancelled);
        if (cancelled || !latest) return;
        // Merge rather than replace, so older pages the customer opened stay put.
        setMessages((current) => mergeById(current, latest.results));
        setPaging((current) => ({ ...current, total: latest.total }));
        setError("");
      } catch (err) {
        if (!cancelled) setError(apiErrorMessage(err, t.offline));
      } finally {
        inFlight = false;
        if (!cancelled) setLoading(false);
      }
    }

    void loadLatest(true);
    // The account timer is shared with the header, pauses in hidden tabs and
    // stops on sign-out.
    const stopPolling = subscribeAccountPoll(() => void loadLatest(false));
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [open, hidden, customerId, t.offline]);

  useEffect(() => {
    // Follow new messages; loading older history must not jump to the bottom.
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [newestId, open]);

  useEffect(() => {
    const input = bodyInputRef.current;
    if (!input) return;
    function fit(field: HTMLTextAreaElement) {
      field.style.height = "0px";
      field.style.height = `${Math.min(field.scrollHeight + 2, 112)}px`;
    }
    fit(input);
    if (typeof ResizeObserver === "undefined") return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      fit(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [body, open]);

  async function loadOlder() {
    if (loadingOlder || !hasOlder) return;
    try {
      setLoadingOlder(true);
      const older = await fetchOlder(paging, knownIdsRef.current);
      setMessages((current) => mergeById(current, older.results));
      setPaging(older.paging);
      setError("");
    } catch (err) {
      setError(apiErrorMessage(err, t.offline));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || sending) return;

    try {
      setSending(true);
      const sent = await sendSupportMessage(trimmed);
      // A poll can land between the POST resolving and this update, already
      // carrying the sent message; merging by id keeps React keys unique.
      setMessages((current) => mergeById(current, [sent]));
      setBody((current) => (current === body ? "" : current));
      setError("");
      setSuccess(t.sent);
    } catch (err) {
      setSuccess("");
      setError(apiErrorMessage(err, t.failed));
    } finally {
      setSending(false);
    }
  }

  /** Closes the panel and puts focus back where it was before the panel had it. */
  function closePanel() {
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    setOpen(false);
    (target?.isConnected ? target : toggleRef.current)?.focus();
  }

  function onPanelKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    closePanel();
  }

  function onBodyKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!body.trim() || sending) return;
    event.currentTarget.form?.requestSubmit();
  }

  if (hidden) return null;

  return (
    <div>
      <button
        ref={toggleRef}
        type="button"
        aria-label={open ? labels.close : labels.open}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (open) return closePanel();
          returnFocusRef.current = null;
          onOpen?.();
          setOpen(true);
          setFocusRequest((count) => count + 1);
        }}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm text-sm font-medium text-pine hover:bg-mint xl:px-2"
      >
        <span className="hidden xl:inline">{open ? t.close : t.help}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinejoin="round"
          className="size-[21px] xl:hidden"
        >
          <path d="M4 17a9 9 0 1 1 5 3.5L3 22z" />
          <path strokeLinecap="round" strokeWidth="2.4" d="M8 12h.01M12 12h.01M16 12h.01" />
        </svg>
      </button>
      {open && (
        <section
          ref={panelRef}
          id={panelId}
          tabIndex={-1}
          aria-labelledby={titleId}
          onKeyDown={onPanelKeyDown}
          className="absolute right-4 top-full z-50 mt-1 flex h-[min(34rem,calc(100dvh-5.5rem))] w-[min(26.5rem,calc(100vw-2rem))] animate-fade-up flex-col overflow-y-auto overscroll-contain rounded-md border border-line bg-paper shadow-lift focus:outline-none sm:right-8 lg:right-[max(3rem,calc((100%-84rem)/2))]"
        >
          <div className="flex shrink-0 items-start justify-between gap-2 bg-pine px-4 py-3 text-white">
            <div>
              <h2 id={titleId} className="font-display text-2xl leading-tight">
                <span className="sr-only">{t.help}</span>
                {t.title}
              </h2>
              <p className="mt-1 text-sm text-white/90">{t.subtitle}</p>
            </div>
            <button
              type="button"
              aria-label={labels.close}
              onClick={closePanel}
              className="grid size-11 shrink-0 place-items-center rounded-md transition-colors hover:bg-card/15 focus-visible:outline-white"
            >
              <CloseIcon className="size-5" />
            </button>
          </div>

          {assistantEnabled && (
            <Link
              href="/assistant"
              onClick={() => setOpen(false)}
              className="border-b border-line px-5 py-3 text-sm font-bold text-blossomdeep"
            >
              {language === "RU"
                ? "Помощь с выбором цветов · AI"
                : language === "UZ"
                  ? "Gul tanlashda yordam · AI"
                  : "Help choosing flowers · AI"}{" "}
              →
            </Link>
          )}

          {!hydrated || !user ? (
            <div className="grid flex-1 place-items-center px-5 py-6 text-center">
              <div>
                <BotanicalIcon id="brand" className="mx-auto size-12 text-pine" />
                <p className="mt-4 text-balance font-display text-2xl leading-tight text-pinedeep">
                  {t.loginText}
                </p>
                <Link
                  href="/profile?mode=login"
                  onClick={() => setOpen(false)}
                  className="mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-md bg-pine px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
                >
                  {t.login}
                </Link>
                {/* #0b6aa8 keeps Telegram's blue at 5.4:1 on paper (WCAG AA body text). */}
                <a
                  href={SUPPORT_TELEGRAM_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex min-h-11 items-center justify-center text-sm font-semibold text-[#0b6aa8] underline-offset-4 hover:underline"
                >
                  {t.telegram}
                </a>
              </div>
            </div>
          ) : user.is_staff ? (
            <div className="grid flex-1 place-items-center px-5 py-6 text-center">
              <div>
                <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-blush text-sm font-extrabold text-blossomdeep">
                  {labels.staffBadge}
                </div>
                <p className="mt-6 text-lg leading-relaxed text-ink">{t.staff}</p>
                <Link
                  href="/admin"
                  onClick={() => setOpen(false)}
                  className="mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-md bg-pine px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
                >
                  {t.admin}
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div
                ref={scrollRef}
                role="log"
                aria-label={t.title}
                className="min-h-24 flex-1 space-y-3 overflow-y-auto overscroll-contain p-4 [overflow-wrap:anywhere]"
              >
                {hasOlder && (
                  <button
                    type="button"
                    onClick={() => void loadOlder()}
                    disabled={loadingOlder}
                    className="mx-auto block min-h-11 rounded-md bg-mint px-4 py-2 text-sm font-semibold text-blossomdeep transition hover:bg-blushdeep disabled:cursor-wait disabled:opacity-60"
                  >
                    {loadingOlder ? "..." : t.earlier}
                  </button>
                )}
                {loading && <p className="text-center text-sm font-semibold text-stone">...</p>}
                {!loading && orderedMessages.length === 0 && (
                  <p className="mx-auto mt-12 max-w-64 text-center text-sm leading-relaxed text-stone">
                    {t.empty}
                  </p>
                )}
                {orderedMessages.map((message) => (
                  <div key={message.id} className="space-y-2">
                    {message.is_from_admin ? (
                      <div className="max-w-[82%] rounded-[1.15rem] rounded-bl-md bg-card px-4 py-3 text-ink shadow-soft">
                        <p className="whitespace-pre-wrap text-sm leading-relaxed">
                          {message.body}
                        </p>
                        <p className="mt-1 text-[11px] font-semibold text-stone">
                          {timeLabel(message.created_at, language)}
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="ml-auto max-w-[82%] rounded-[1.15rem] rounded-br-md bg-blossomdeep px-4 py-3 text-white shadow-soft">
                          <p className="whitespace-pre-wrap text-sm leading-relaxed">
                            {message.body}
                          </p>
                          <p className="mt-1 text-right text-[11px] font-semibold text-white/70">
                            {timeLabel(message.created_at, language)}
                          </p>
                        </div>
                        {message.admin_reply && (
                          <div className="max-w-[82%] rounded-[1.15rem] rounded-bl-md bg-card px-4 py-3 text-ink shadow-soft">
                            <p className="whitespace-pre-wrap text-sm leading-relaxed">
                              {message.admin_reply}
                            </p>
                            <p className="mt-1 text-[11px] font-semibold text-stone">
                              {timeLabel(message.replied_at, language)}
                            </p>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>

              {error && (
                <p
                  role="alert"
                  className="mx-4 mb-2 rounded-md bg-berrysoft px-4 py-2 text-sm font-semibold text-berry"
                >
                  {error}
                </p>
              )}
              {success && !error && (
                <p
                  role="status"
                  className="mx-4 mb-2 rounded-md bg-mint px-4 py-2 text-sm font-semibold text-leaf"
                >
                  {success}
                </p>
              )}

              <form onSubmit={onSubmit} className="border-t border-line bg-card p-3">
                <div className="flex items-end gap-2">
                  <textarea
                    ref={bodyInputRef}
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    onKeyDown={onBodyKeyDown}
                    rows={1}
                    aria-label={t.placeholder}
                    placeholder={t.placeholder}
                    className="max-h-28 min-h-11 min-w-0 flex-1 resize-none overflow-y-auto rounded-md border border-control bg-card px-3 py-2.5 text-base leading-5 transition-colors placeholder:text-stone focus:border-pine"
                  />
                  <button
                    type="submit"
                    disabled={!body.trim() || sending}
                    aria-label={t.send}
                    aria-busy={sending}
                    className="grid h-11 min-w-11 shrink-0 place-items-center rounded-md bg-pine text-sm font-semibold text-white transition-colors hover:bg-pinedeep disabled:cursor-not-allowed disabled:opacity-55 sm:px-4"
                  >
                    {sending ? (
                      "..."
                    ) : (
                      <>
                        <span className="hidden sm:inline">{t.send}</span>
                        <ArrowRightIcon className="size-5 sm:hidden" />
                      </>
                    )}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      )}
    </div>
  );
}
