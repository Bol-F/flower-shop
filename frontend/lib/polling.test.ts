// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_POLL_INTERVAL_MS, subscribeAccountPoll } from "./polling";

const mocks = vi.hoisted(() => ({
  signedIn: true,
  authListeners: new Set<() => void>(),
}));

vi.mock("./api", () => ({
  loadAuth: () => (mocks.signedIn ? { user: { id: 1 }, access: "a", refresh: "r" } : null),
  subscribeAuth: (listener: () => void) => {
    mocks.authListeners.add(listener);
    return () => mocks.authListeners.delete(listener);
  },
}));

let visibility: DocumentVisibilityState = "visible";

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function setSignedIn(next: boolean) {
  mocks.signedIn = next;
  for (const listener of [...mocks.authListeners]) listener();
}

const stops: Array<() => void> = [];
function subscribe(task: () => void) {
  const stop = subscribeAccountPoll(task);
  stops.push(stop);
  return stop;
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  mocks.signedIn = true;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
});

describe("shared account poller", () => {
  it("drives every subscriber from one timer", () => {
    const header = vi.fn();
    const chat = vi.fn();
    subscribe(header);
    subscribe(chat);

    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS - 1);
    expect(header).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(header).toHaveBeenCalledTimes(1);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 3);
    expect(header).toHaveBeenCalledTimes(4);
    expect(chat).toHaveBeenCalledTimes(4);
  });

  it("joins a late subscriber to the running schedule instead of starting another", () => {
    const first = vi.fn();
    const late = vi.fn();
    subscribe(first);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS / 2);
    subscribe(late);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS / 2);
    expect(first).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("stops the timer when the last subscriber leaves", () => {
    const task = vi.fn();
    const stopA = subscribe(task);
    const stopB = subscribe(task);
    stopA();
    stopA();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS);
    expect(task).toHaveBeenCalledTimes(1);

    stopB();
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.authListeners.size).toBe(0);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 5);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("pauses while the tab is hidden and catches up once when it is shown", () => {
    const task = vi.fn();
    subscribe(task);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS);
    expect(task).toHaveBeenCalledTimes(1);

    setVisibility("hidden");
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 6);
    expect(task).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    vi.advanceTimersByTime(0);
    expect(task).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS);
    expect(task).toHaveBeenCalledTimes(3);
  });

  it("keeps the schedule after a short hide instead of polling again at once", () => {
    const task = vi.fn();
    subscribe(task);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 0.3);
    setVisibility("hidden");
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 0.2);
    setVisibility("visible");

    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 0.5 - 1);
    expect(task).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("does not start in a hidden tab", () => {
    visibility = "hidden";
    const task = vi.fn();
    subscribe(task);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 3);
    expect(task).not.toHaveBeenCalled();
  });

  it("stops when signed out and resumes on the next sign-in", () => {
    const task = vi.fn();
    subscribe(task);

    setSignedIn(false);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS * 3);
    expect(task).not.toHaveBeenCalled();

    setSignedIn(true);
    vi.advanceTimersByTime(0);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("skips a run when the session ended before the timer fired", () => {
    const task = vi.fn();
    subscribe(task);
    // Another tab cleared the session; this tab has not been told yet.
    mocks.signedIn = false;
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS);
    expect(task).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not run a task that an earlier task in the same run stopped", () => {
    let stopSecond = () => {};
    const second = vi.fn();
    subscribe(() => stopSecond());
    stopSecond = subscribe(second);

    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS);
    expect(second).not.toHaveBeenCalled();
  });

  it("keeps polling after a task throws", () => {
    const task = vi.fn<() => void>(() => {
      throw new Error("boom");
    });
    subscribe(task);
    expect(() => vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS)).toThrow("boom");
    expect(vi.getTimerCount()).toBe(1);
    task.mockImplementation(() => undefined);
    vi.advanceTimersByTime(ACCOUNT_POLL_INTERVAL_MS);
    expect(task).toHaveBeenCalledTimes(2);
  });
});
