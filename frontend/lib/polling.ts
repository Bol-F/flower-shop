import { loadAuth, subscribeAuth } from "./api";

/**
 * One timer for the background refreshes of the signed-in account: the staff
 * unread count in the header and the open customer support chat. Each used to
 * run its own interval; they now share this one.
 *
 * - The timer is armed only while something is subscribed.
 * - It pauses while the tab is hidden. When the tab is shown again a run that
 *   fell due meanwhile happens at once; otherwise the schedule continues.
 * - Nothing runs while signed out, and signing out stops the timer. Every task
 *   reads an authenticated endpoint, so a run then could only fail.
 *
 * Subscribers make their own first request and handle their own errors; the
 * poller only repeats the task. What each task fetches is up to the task.
 */
export const ACCOUNT_POLL_INTERVAL_MS = 10_000;

type PollTask = () => void;

const tasks = new Set<PollTask>();
let timer: ReturnType<typeof setTimeout> | undefined;
let lastRunAt = 0;
let stopListening: (() => void) | null = null;

function mayRun() {
  return document.visibilityState !== "hidden" && loadAuth() !== null;
}

function disarm() {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
}

function arm(delay: number) {
  disarm();
  timer = setTimeout(run, Math.max(0, delay));
}

function run() {
  timer = undefined;
  if (!mayRun()) return;
  lastRunAt = Date.now();
  // Re-arm first, so the schedule survives a task that throws.
  arm(ACCOUNT_POLL_INTERVAL_MS);
  for (const task of [...tasks]) {
    // A task stopped by an earlier one in this run does not run.
    if (tasks.has(task)) task();
  }
}

/** Follows visibility and sign-in: stops the timer, or re-arms it when due. */
function sync() {
  if (!mayRun()) {
    disarm();
    return;
  }
  if (timer === undefined) arm(lastRunAt + ACCOUNT_POLL_INTERVAL_MS - Date.now());
}

function listen() {
  document.addEventListener("visibilitychange", sync);
  const stopAuth = subscribeAuth(sync);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    stopAuth();
  };
}

/**
 * Repeats `task` on the shared account timer until the returned function is
 * called. The caller has just loaded, so the first repeat comes one interval
 * after the timer was (re)started, or on the next shared run if it already runs.
 */
export function subscribeAccountPoll(task: PollTask): () => void {
  // Each subscription is its own entry, even for the same function.
  const entry: PollTask = () => task();
  if (tasks.size === 0) {
    lastRunAt = Date.now();
    stopListening = listen();
  }
  tasks.add(entry);
  sync();
  return () => {
    if (!tasks.delete(entry) || tasks.size > 0) return;
    disarm();
    stopListening?.();
    stopListening = null;
  };
}
