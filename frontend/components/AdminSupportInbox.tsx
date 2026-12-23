"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ApiError,
  OfflineError,
  fetchAdminMessagesPage,
  login as apiLogin,
  markSupportMessageRead,
  sendAdminSupportMessage,
  type AdminSupportMessage,
  type Paged,
} from "@/lib/api";
import { ArrowRightIcon } from "./icons";
import PasswordInput from "./account/PasswordInput";
import { inputClass, primaryButtonClass } from "./account/ui";
import { fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import {
  formatStaffDateTime,
  plural,
  staffCopy,
  staffErrorMessage,
  staffMessageText,
  type StaffMessage,
  type StaffMessageKey,
} from "./staff/staffCopy";

type Conversation = {
  key: string;
  name: string;
  email: string;
  messages: AdminSupportMessage[];
  lastMessage: AdminSupportMessage;
  unread: number;
};

/** Oldest page loaded so far, and the server's row count for that list. */
type Paging = { page: number; total: number; done: boolean };

const POLL_MS = 7000;
/** Unread customer messages are re-read in full on every poll, up to this many pages. */
const MAX_UNREAD_PAGES = 10;
/** Most pages one "show earlier" click follows before stopping. */
const MAX_OLDER_PAGES = 5;
const FIRST_PAGE: Paging = { page: 1, total: 0, done: false };

function firstError(error: unknown, fallback: StaffMessageKey): StaffMessage {
  if (error instanceof OfflineError) return { key: "offline" };
  return staffErrorMessage(error, { key: fallback });
}

function initials(name: string, email: string) {
  const source = name.trim() || email.trim();
  return source.slice(0, 2).toUpperCase();
}

/** Stable identity of the customer a message belongs to. */
function conversationKey(message: AdminSupportMessage) {
  return message.user_email || `user-${message.id}`;
}

function chronological(a: AdminSupportMessage, b: AdminSupportMessage) {
  return new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id - b.id;
}

/** Snapshot of this tab's reads for a merge, forgetting those the server now confirms. */
function pendingReads(locallyRead: Set<number>, fetched: AdminSupportMessage[]) {
  for (const message of fetched) {
    if (message.is_read) locallyRead.delete(message.id);
  }
  return new Set(locallyRead);
}

function withLocalReads(message: AdminSupportMessage, readIds: ReadonlySet<number>) {
  return readIds.has(message.id) && !message.is_read ? { ...message, is_read: true } : message;
}

function mergeById(
  current: AdminSupportMessage[],
  incoming: AdminSupportMessage[],
  readIds: ReadonlySet<number>,
) {
  if (incoming.length === 0) return current;
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, withLocalReads(message, readIds));
  return [...byId.values()];
}

/**
 * Accumulate the newest page and every unread message. Nothing already loaded is
 * dropped, so a conversation never disappears because newer traffic pushed it
 * off the first page. When the unread list was read in full, older rows the
 * server no longer lists as unread were read elsewhere (another tab or staff).
 */
function mergeQueue(
  current: AdminSupportMessage[],
  latest: AdminSupportMessage[],
  unread: AdminSupportMessage[],
  unreadComplete: boolean,
  readIds: ReadonlySet<number>,
) {
  const merged = mergeById(mergeById(current, latest, readIds), unread, readIds);
  if (!unreadComplete || latest.length === 0) return merged;
  const unreadIds = new Set(unread.map((message) => message.id));
  // Only rows that already existed when the unread list was requested.
  const settledUpTo = Math.max(...latest.map((message) => message.id));
  return merged.map((message) =>
    !message.is_from_admin &&
    !message.is_read &&
    message.id <= settledUpTo &&
    !unreadIds.has(message.id)
      ? { ...message, is_read: true }
      : message,
  );
}

/** A customer with neither a username nor an email is called `unnamed`. */
function buildConversations(messages: AdminSupportMessage[], unnamed: string): Conversation[] {
  const grouped = new Map<string, AdminSupportMessage[]>();

  for (const message of messages) {
    const key = conversationKey(message);
    grouped.set(key, [...(grouped.get(key) ?? []), message]);
  }

  return [...grouped.entries()]
    .map(([key, group]) => {
      const ordered = [...group].sort(chronological);
      const lastMessage = ordered[ordered.length - 1];
      return {
        key,
        name: lastMessage.user_username || lastMessage.user_email || unnamed,
        email: lastMessage.user_email,
        messages: ordered,
        lastMessage,
        unread: ordered.filter((message) => !message.is_from_admin && !message.is_read).length,
      };
    })
    .sort((a, b) => chronological(b.lastMessage, a.lastMessage));
}

/** Next older pages of a list, stopping at the first page that adds something new. */
async function fetchOlder(
  fetchPage: (page: number) => Promise<Paged<AdminSupportMessage>>,
  paging: Paging,
  known: ReadonlySet<number>,
) {
  const results: AdminSupportMessage[] = [];
  let next = paging;
  for (let step = 0; step < MAX_OLDER_PAGES; step++) {
    const page = next.page + 1;
    let data: Paged<AdminSupportMessage>;
    try {
      data = await fetchPage(page);
    } catch (err) {
      // The list shrank since its count was read; there is nothing older.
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

function AdminLogin() {
  const { setUser, setName, language } = useStore();
  const t = staffCopy[language].inbox;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<StaffMessage | null>(null);
  const errorText = staffMessageText(error, language);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      setSubmitting(true);
      const user = await apiLogin(email, password);
      setUser(user);
      setName(user.username);
      if (!user.is_staff) {
        setError({ key: "notAdmin" });
      }
    } catch (err) {
      setError(firstError(err, "signInFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-[calc(100vh-66px)] bg-paper px-5 py-10">
      <section className="mx-auto max-w-md rounded-md border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="text-sm font-extrabold uppercase tracking-[0.18em] text-blossomdeep">
          {t.eyebrow}
        </p>
        <h1 className="mt-2 font-display text-4xl font-extrabold text-ink">{t.loginTitle}</h1>
        <p className="mt-2 text-sm leading-relaxed text-stone">{t.loginIntro}</p>

        <form onSubmit={onSubmit} className="mt-7 space-y-4">
          <label className="block">
            <span className="text-sm font-bold text-ink">{t.email}</span>
            <input
              required
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={inputClass}
            />
          </label>
          <div>
            <label htmlFor="admin-password" className="block text-sm font-bold text-ink">
              {t.password}
            </label>
            <PasswordInput
              id="admin-password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={inputClass}
            />
          </div>
          {errorText && (
            <p
              role="alert"
              className="rounded-md bg-berrysoft px-4 py-3 text-sm font-medium text-berrydeep"
            >
              {errorText}
            </p>
          )}
          <button type="submit" disabled={submitting} className={`w-full ${primaryButtonClass}`}>
            {submitting ? t.signingIn : t.signIn}
          </button>
        </form>
      </section>
    </main>
  );
}

export default function AdminSupportInbox() {
  const { user, hydrated, language } = useStore();
  const t = staffCopy[language].inbox;

  if (!hydrated) {
    return (
      <main className="grid min-h-[calc(100vh-66px)] place-items-center bg-paper">
        <p className="text-sm font-bold text-stone">{t.loading}</p>
      </main>
    );
  }

  if (!user) return <AdminLogin />;

  if (!user.is_staff) {
    return (
      <main className="grid min-h-[calc(100vh-66px)] place-items-center bg-paper px-5 text-center">
        <section className="max-w-md rounded-md border border-line bg-card p-5 shadow-soft sm:p-8">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-blush text-2xl font-extrabold text-blossomdeep">
            !
          </div>
          <h1 className="mt-4 font-display text-3xl font-extrabold text-ink">{t.staffOnlyTitle}</h1>
          <p className="mt-2 text-sm leading-relaxed text-stone">{t.staffOnlyText}</p>
        </section>
      </main>
    );
  }

  // Drafts and selection belong to one staff session; a new account starts clean.
  return <SupportInbox key={user.id} />;
}

function SupportInbox() {
  const { language } = useStore();
  const text = staffCopy[language];
  const t = text.inbox;
  const [messages, setMessages] = useState<AdminSupportMessage[]>([]);
  const [listPaging, setListPaging] = useState<Paging>(FIRST_PAGE);
  const [threadPaging, setThreadPaging] = useState<Record<string, Paging>>({});
  // The reply recipient. Set explicitly (first load or a click) and never derived
  // from list order, so polling can't move a draft to another customer.
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<StaffMessage | null>(null);
  const [threadOpen, setThreadOpen] = useState(false);
  const threadHeading = useRef<HTMLHeadingElement>(null);
  const listButton = useRef<HTMLButtonElement | null>(null);
  const thread = useRef<HTMLDivElement>(null);
  const replyInputRef = useRef<HTMLTextAreaElement>(null);
  const loadInFlightRef = useRef(false);
  // Messages this tab marked read, kept read until a fetch shows the server agrees.
  const locallyReadRef = useRef(new Set<number>());

  const unnamed = text.common.customer;
  const conversations = useMemo(() => buildConversations(messages, unnamed), [messages, unnamed]);
  const errorText = staffMessageText(error, language);
  const selectedConversation =
    conversations.find((conversation) => conversation.key === selectedKey) ?? null;
  const selectedEmail = selectedConversation?.email || null;
  const reply = selectedKey ? (drafts[selectedKey] ?? "") : "";
  const totalMessages = Math.max(listPaging.total, messages.length);
  const hasOlderChats = !listPaging.done && messages.length < listPaging.total;
  const selectedThreadPaging = selectedKey ? threadPaging[selectedKey] : undefined;
  const hasOlderInThread = Boolean(
    selectedConversation &&
    selectedThreadPaging &&
    !selectedThreadPaging.done &&
    selectedConversation.messages.length < selectedThreadPaging.total,
  );

  async function loadMessages(showSpinner = false) {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    try {
      if (showSpinner) setLoading(true);
      // Newest page first, then the unread list, so the unread list is the later
      // snapshot when reconciling read state.
      const latest = await fetchAdminMessagesPage();
      const unread: AdminSupportMessage[] = [];
      let unreadComplete = false;
      for (let page = 1; page <= MAX_UNREAD_PAGES; page++) {
        const data = await fetchAdminMessagesPage({ isRead: false, page });
        unread.push(...data.results);
        if (!data.next) {
          unreadComplete = true;
          break;
        }
      }
      const readIds = pendingReads(locallyReadRef.current, latest.results);
      setMessages((current) =>
        mergeQueue(current, latest.results, unread, unreadComplete, readIds),
      );
      setListPaging((current) => ({ ...current, total: latest.count }));
      const newest = latest.results[0] ?? unread[0];
      if (newest) {
        const firstKey = conversationKey(newest);
        setSelectedKey((current) => current ?? firstKey);
      }
      setError(null);
    } catch (err) {
      setError(firstError(err, "inboxLoadFailed"));
    } finally {
      loadInFlightRef.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    const firstLoad = window.setTimeout(() => {
      void loadMessages(true);
    }, 0);
    const timer = window.setInterval(() => void loadMessages(false), POLL_MS);
    return () => {
      window.clearTimeout(firstLoad);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    // Load the open customer's own thread so history beyond the queue pages shows.
    if (!selectedEmail) return;
    let active = true;
    fetchAdminMessagesPage({ userEmail: selectedEmail }).then(
      (data) => {
        if (!active) return;
        const readIds = pendingReads(locallyReadRef.current, data.results);
        setMessages((current) => mergeById(current, data.results, readIds));
        setThreadPaging((current) => ({
          ...current,
          [selectedEmail]: { ...(current[selectedEmail] ?? FIRST_PAGE), total: data.count },
        }));
      },
      () => {
        // The queue poll reports connectivity problems.
      },
    );
    return () => {
      active = false;
    };
  }, [selectedEmail]);

  useEffect(() => {
    const input = replyInputRef.current;
    if (!input) return;
    input.style.height = "0px";
    input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
  }, [reply, threadOpen]);

  const latestId = selectedConversation?.lastMessage.id;
  useEffect(() => {
    const panel = thread.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [selectedKey, threadOpen, latestId]);

  function showList() {
    setThreadOpen(false);
    requestAnimationFrame(() => listButton.current?.focus());
  }

  async function selectConversation(conversation: Conversation) {
    setSelectedKey(conversation.key);
    setThreadOpen(true);
    if (window.matchMedia?.("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => threadHeading.current?.focus());
    }
    const unread = conversation.messages.filter(
      (message) => !message.is_from_admin && !message.is_read,
    );
    if (unread.length === 0) return;
    const unreadIds = new Set(unread.map((message) => message.id));
    for (const id of unreadIds) locallyReadRef.current.add(id);
    setMessages((current) =>
      current.map((message) =>
        unreadIds.has(message.id) ? { ...message, is_read: true } : message,
      ),
    );
    const results = await Promise.allSettled(
      unread.map((message) => markSupportMessageRead(message.id)),
    );
    // Let the next poll restore the server's state for anything not saved.
    results.forEach((result, index) => {
      if (result.status === "rejected") locallyReadRef.current.delete(unread[index].id);
    });
  }

  async function loadOlderChats() {
    if (loadingOlder || !hasOlderChats) return;
    try {
      setLoadingOlder(true);
      const known = new Set(messages.map((message) => message.id));
      const older = await fetchOlder((page) => fetchAdminMessagesPage({ page }), listPaging, known);
      const readIds = pendingReads(locallyReadRef.current, older.results);
      setMessages((current) => mergeById(current, older.results, readIds));
      setListPaging(older.paging);
      setError(null);
    } catch (err) {
      setError(firstError(err, "olderChatsFailed"));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function loadOlderInThread() {
    const email = selectedEmail;
    if (loadingOlder || !email || !selectedThreadPaging || !hasOlderInThread) return;
    try {
      setLoadingOlder(true);
      const known = new Set(messages.map((message) => message.id));
      const older = await fetchOlder(
        (page) => fetchAdminMessagesPage({ page, userEmail: email }),
        selectedThreadPaging,
        known,
      );
      const readIds = pendingReads(locallyReadRef.current, older.results);
      setMessages((current) => mergeById(current, older.results, readIds));
      setThreadPaging((current) => ({ ...current, [email]: older.paging }));
      setError(null);
    } catch (err) {
      setError(firstError(err, "earlierMessagesFailed"));
    } finally {
      setLoadingOlder(false);
    }
  }

  function setReply(value: string) {
    if (!selectedKey) return;
    const key = selectedKey;
    setDrafts((current) => ({ ...current, [key]: value }));
  }

  async function onReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = selectedKey;
    if (!key || sending) return;
    const draft = drafts[key] ?? "";
    const trimmed = draft.trim();
    // The target comes from the selected customer only, never from list position.
    const target = conversations.find((conversation) => conversation.key === key)?.lastMessage;
    if (!trimmed || !target || conversationKey(target) !== key) return;

    try {
      setSending(true);
      const sent = await sendAdminSupportMessage(target.id, trimmed);
      const readIds = pendingReads(locallyReadRef.current, [sent]);
      setMessages((current) => mergeById(current, [sent], readIds));
      setDrafts((current) => {
        // Keep anything typed while the reply was in flight.
        if (current[key] !== draft) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
      setError(null);
    } catch (err) {
      setError(firstError(err, "sendFailed"));
    } finally {
      setSending(false);
    }
  }

  function onReplyKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!reply.trim() || sending) return;
    event.currentTarget.form?.requestSubmit();
  }

  const showThread = threadOpen && !!selectedConversation;
  return (
    <main className="bg-paper sm:px-4 sm:py-4">
      <section className="mx-auto grid h-[calc(100dvh-4.1rem)] min-h-80 max-w-7xl grid-cols-1 grid-rows-1 overflow-hidden bg-card sm:h-[calc(100dvh-6.1rem)] sm:rounded-md sm:border sm:border-line lg:h-[calc(100dvh-7rem)] lg:grid-cols-[23rem_minmax(0,1fr)]">
        <aside
          className={`min-h-0 flex-col border-line bg-paper lg:flex lg:border-r ${showThread ? "hidden" : "flex"}`}
        >
          <div className="border-b border-line px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-blossomdeep">
                  {t.eyebrow}
                </p>
                <h1 className="font-display text-2xl font-extrabold text-ink">{t.title}</h1>
                <p className="mt-1 text-xs font-bold text-stone">
                  {plural(language, conversations.length, t.chats)} ·{" "}
                  {plural(language, totalMessages, t.messages)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadMessages(true)}
                className="min-h-11 rounded-md border border-line bg-card px-4 py-2 text-sm font-semibold text-pine transition hover:bg-mint"
              >
                {t.refresh}
              </button>
            </div>
            {errorText && !showThread && (
              <p
                role="alert"
                className="mt-3 rounded-md bg-berrysoft px-3 py-2 text-sm text-berrydeep"
              >
                {errorText}
              </p>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {loading && conversations.length === 0 && (
              <div className="grid gap-3 p-5">
                {[0, 1, 2].map((item) => (
                  <div key={item} className="animate-pulse rounded-2xl bg-card p-3">
                    <div className="h-4 w-32 rounded-full bg-line" />
                    <div className="mt-2 h-3 rounded-full bg-line" />
                  </div>
                ))}
              </div>
            )}
            {!loading && conversations.length === 0 && (
              <div className="p-5 text-center">
                <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-blush text-lg font-extrabold text-blossomdeep">
                  0
                </div>
                <p className="mt-3 font-display text-lg font-bold text-ink">{t.emptyTitle}</p>
                <p className="mt-1 text-sm leading-relaxed text-stone">{t.emptyText}</p>
              </div>
            )}
            {conversations.map((conversation) => {
              const active = selectedConversation?.key === conversation.key;
              const draft = drafts[conversation.key]?.trim();
              return (
                <button
                  key={conversation.key}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={(event) => {
                    listButton.current = event.currentTarget;
                    void selectConversation(conversation);
                  }}
                  className={`flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left transition ${
                    active ? "bg-mint shadow-[inset_3px_0_var(--color-pine)]" : "hover:bg-card/70"
                  }`}
                >
                  <span className="grid size-12 shrink-0 place-items-center rounded-full bg-blossomdeep text-sm font-extrabold text-white">
                    {initials(conversation.name, conversation.email)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-x-2">
                      <span className="truncate text-sm font-extrabold text-ink">
                        {conversation.name}
                      </span>
                      <span className="shrink-0 text-[11px] font-semibold text-stone">
                        {formatStaffDateTime(conversation.lastMessage.created_at, language)}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-stone">
                      {draft && !active ? (
                        <>
                          <span className="font-bold text-berry">{t.draft}</span>
                          {draft}
                        </>
                      ) : (
                        <>
                          {conversation.lastMessage.is_from_admin ? text.common.you : ""}
                          {conversation.lastMessage.body}
                        </>
                      )}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="rounded-full bg-blush px-2 py-0.5 text-[11px] font-extrabold text-blossomdeep">
                      {conversation.messages.length}
                    </span>
                    {conversation.unread > 0 && (
                      <span className="grid min-h-5 min-w-5 place-items-center rounded-full bg-blossomdeep text-[11px] font-bold text-white">
                        {conversation.unread}
                        <span className="sr-only">
                          {plural(language, conversation.unread, t.unreadCount)}
                        </span>
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
            {hasOlderChats && (
              <div className="p-4 text-center">
                <button
                  type="button"
                  onClick={() => void loadOlderChats()}
                  disabled={loadingOlder}
                  className="min-h-11 rounded-md border border-line bg-card px-4 py-2 text-sm font-semibold text-pine transition hover:bg-mint disabled:cursor-wait disabled:opacity-60"
                >
                  {loadingOlder ? t.loadingMore : t.olderChats}
                </button>
              </div>
            )}
          </div>
        </aside>

        <section className={`min-h-0 min-w-0 flex-col lg:flex ${showThread ? "flex" : "hidden"}`}>
          {selectedConversation ? (
            <>
              <header className="flex items-center gap-3 border-b border-line bg-card px-3 py-2 lg:px-5 lg:py-4">
                <button
                  type="button"
                  aria-label={t.title}
                  className="grid size-11 shrink-0 place-items-center rounded-md text-pine hover:bg-mint lg:hidden"
                  onClick={showList}
                >
                  <ArrowRightIcon className="size-5 rotate-180" />
                </button>
                <span className="hidden size-11 shrink-0 place-items-center rounded-full bg-blossomdeep lg:grid text-sm font-extrabold text-white">
                  {initials(selectedConversation.name, selectedConversation.email)}
                </span>
                <div className="min-w-0">
                  <h2
                    tabIndex={-1}
                    ref={threadHeading}
                    className="truncate text-base font-extrabold text-ink"
                  >
                    {selectedConversation.name}
                  </h2>
                  <p className="truncate text-xs font-semibold text-stone">
                    {selectedConversation.email}
                  </p>
                </div>
              </header>

              <div
                ref={thread}
                className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain bg-paper px-3 py-4 [overflow-wrap:anywhere] sm:px-5"
              >
                {hasOlderInThread && (
                  <button
                    type="button"
                    onClick={() => void loadOlderInThread()}
                    disabled={loadingOlder}
                    className="mx-auto block min-h-11 rounded-md bg-card px-4 py-1.5 text-xs font-extrabold text-blossomdeep shadow-soft transition hover:bg-paper disabled:cursor-wait disabled:opacity-60"
                  >
                    {loadingOlder ? t.loadingMore : t.earlierMessages}
                  </button>
                )}
                {selectedConversation.messages.map((message) => (
                  <div key={message.id} className="space-y-2">
                    {message.is_from_admin ? (
                      <div className="ml-auto max-w-[90%] rounded-xl sm:max-w-[78%] rounded-br-md bg-pine px-4 py-3 text-white shadow-soft">
                        <p className="whitespace-pre-wrap text-sm leading-relaxed">
                          {message.body}
                        </p>
                        <p className="mt-2 text-right text-[11px] font-semibold text-white/70">
                          {formatStaffDateTime(message.created_at, language)}
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="max-w-[90%] rounded-xl sm:max-w-[78%] rounded-bl-md bg-card px-4 py-3 shadow-soft">
                          <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
                            {message.body}
                          </p>
                          <p className="mt-2 text-[11px] font-semibold text-stone">
                            {formatStaffDateTime(message.created_at, language)}
                          </p>
                        </div>
                        {message.admin_reply && (
                          <div className="ml-auto max-w-[90%] rounded-xl sm:max-w-[78%] rounded-br-md bg-pine px-4 py-3 text-white shadow-soft">
                            <p className="whitespace-pre-wrap text-sm leading-relaxed">
                              {message.admin_reply}
                            </p>
                            <p className="mt-2 text-right text-[11px] font-semibold text-white/70">
                              {message.replied_at
                                ? formatStaffDateTime(message.replied_at, language)
                                : ""}
                            </p>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>

              <form onSubmit={onReply} className="border-t border-line bg-card p-3 sm:p-4">
                {errorText && showThread && (
                  <p role="alert" className="mb-2 text-sm text-berrydeep">
                    {errorText}
                  </p>
                )}
                <p
                  id="support-reply-recipient"
                  className="mb-2 truncate text-xs font-bold text-stone"
                >
                  {t.replyingTo} <span className="text-ink">{selectedConversation.name}</span>
                  {selectedConversation.email &&
                  selectedConversation.email !== selectedConversation.name
                    ? ` · ${selectedConversation.email}`
                    : ""}
                </p>
                <div className="flex items-end gap-2">
                  <textarea
                    ref={replyInputRef}
                    value={reply}
                    onChange={(event) => setReply(event.target.value)}
                    onKeyDown={onReplyKeyDown}
                    rows={1}
                    aria-label={fill(t.replyLabel, { name: selectedConversation.name })}
                    aria-describedby="support-reply-recipient"
                    placeholder={fill(t.replyPlaceholder, { name: selectedConversation.name })}
                    className="max-h-32 min-h-12 min-w-0 flex-1 resize-none overflow-y-auto rounded-md border border-control bg-card px-3 py-3 text-base leading-6 outline-none transition placeholder:text-stone focus:border-blossomdeep focus:bg-card"
                  />
                  <button
                    type="submit"
                    disabled={!reply.trim() || sending}
                    className={`min-h-12 max-w-[45%] [overflow-wrap:anywhere] ${primaryButtonClass}`}
                  >
                    {sending ? t.sending : t.send}
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="grid flex-1 place-items-center bg-blush text-center">
              <div>
                <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-card text-2xl font-extrabold text-blossomdeep shadow-soft">
                  B
                </div>
                <p className="mt-3 text-sm font-bold text-stone">{t.choose}</p>
              </div>
            </div>
          )}
        </section>
      </section>
    </main>
  );
}
