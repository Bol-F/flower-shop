"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  fetchAdminMessagesPage,
  fetchAdminUnreadCount,
  type AdminSupportMessage,
} from "@/lib/api";
import { headingClass, panelClass, textButtonClass } from "../account/ui";
import { buildConversations } from "./conversations";
import {
  formatStaffDateTime,
  plural,
  staffErrorMessage,
  staffMessageText,
  useStaffText,
  type StaffMessage,
} from "./staffCopy";

export const STAFF_SUPPORT_POLL_MS = 10000;

/** Conversations previewed here; replying happens in the support inbox. */
const PREVIEW_CONVERSATIONS = 5;

const isForbidden = (reason: unknown) => reason instanceof ApiError && reason.status === 403;

/**
 * The latest support conversations. The list comes from the newest page of
 * messages; the unread total comes from the server's own count, so it covers
 * every message, not just the ones loaded here.
 */
export default function StaffSupportQueue() {
  const { language, t } = useStaffText();
  const [messages, setMessages] = useState<AdminSupportMessage[]>([]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<StaffMessage | null>(null);
  const conversations = useMemo(
    () => buildConversations(messages, t.common.customer),
    [messages, t.common.customer],
  );

  useEffect(() => {
    let active = true;

    async function load() {
      const [page, unread] = await Promise.allSettled([
        fetchAdminMessagesPage(),
        fetchAdminUnreadCount(),
      ]);
      if (!active) return;
      const forbidden = [page, unread].some(
        (result) => result.status === "rejected" && isForbidden(result.reason),
      );
      if (forbidden) {
        // A permission does not come back by polling: stop until the page is reopened.
        window.clearInterval(timer);
        setMessages([]);
        setUnreadCount(null);
        setError({ key: "supportForbidden" });
      } else {
        if (page.status === "fulfilled") {
          setMessages(page.value.results);
          setError(null);
        } else {
          setError(staffErrorMessage(page.reason, { key: "supportRetry" }));
        }
        if (unread.status === "fulfilled") setUnreadCount(unread.value);
      }
      setLoaded(true);
    }

    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, STAFF_SUPPORT_POLL_MS);
    return () => {
      active = false;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);

  const errorText = staffMessageText(error, language);

  return (
    <section
      id="staff-queue"
      tabIndex={-1}
      aria-labelledby="staff-support-queue"
      className={`${panelClass} scroll-mt-24`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 id="staff-support-queue" className={headingClass}>
            {t.support.title}
          </h2>
          {unreadCount !== null && (
            <p className="text-sm text-stone">
              {unreadCount === 0
                ? t.support.noUnread
                : plural(language, unreadCount, t.support.unread)}
            </p>
          )}
        </div>
        <Link href="/admin" className={textButtonClass}>
          {t.support.openInbox}
        </Link>
      </div>

      {errorText && (
        <p role="status" className="mt-3 text-sm text-stone">
          {errorText}
        </p>
      )}
      {!loaded && <p className="mt-3 text-sm text-stone">{t.support.loading}</p>}
      {loaded && !errorText && conversations.length === 0 && (
        <p className="mt-3 text-sm text-stone">{t.support.empty}</p>
      )}

      {conversations.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {conversations.slice(0, PREVIEW_CONVERSATIONS).map((conversation) => (
            <li key={conversation.key}>
              <Link
                href="/admin"
                className="flex min-h-11 flex-col gap-1 py-3 sm:flex-row sm:items-start sm:gap-3 transition-colors hover:bg-paper"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="truncate text-sm font-semibold text-ink">
                      {conversation.name}
                    </span>
                    {conversation.waiting && (
                      <span className="text-xs text-stone">{t.support.waiting}</span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-stone">
                    {conversation.lastMessage.is_from_admin ? t.common.you : ""}
                    {conversation.lastMessage.body}
                  </span>
                </span>
                <span className="flex flex-wrap items-baseline gap-x-3 text-xs text-stone sm:block sm:text-right">
                  {formatStaffDateTime(conversation.lastMessage.created_at, language)}
                  {/* Only the newest messages are loaded, so this marks unread ones
                      rather than counting a total that may be incomplete. */}
                  {conversation.unread > 0 && (
                    <span className="mt-1 block font-semibold text-pine">
                      {t.support.unreadTag}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
