// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { getByRole, waitFor } from "@testing-library/react";
import { useEffect, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import StaffOrderRow from "./StaffOrderRow";
import { staffOrder } from "./staffOrderFixture";

type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

let previousActEnvironment: boolean | undefined;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // Rendered the way the browser does, outside act(), so effects run on React's own schedule.
  previousActEnvironment = (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = false;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

/** A commit slow enough that React yields before running the passive effects. */
function SlowCommit() {
  useLayoutEffect(() => {
    const end = performance.now() + 30;
    while (performance.now() < end) {
      // Busy wait on purpose.
    }
  });
  return null;
}

it("moves focus to the delivery confirmation even when the row's mount effects are pending", async () => {
  let mountEffectsRan = false;
  function EffectProbe() {
    useEffect(() => {
      mountEffectsRan = true;
    }, []);
    return null;
  }

  let effectsPendingAtClick: boolean | undefined;
  const clicked = new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      const deliver = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Delivered",
      );
      if (!deliver) return;
      observer.disconnect();
      effectsPendingAtClick = !mountEffectsRan;
      deliver.focus();
      deliver.click();
      resolve();
    });
    observer.observe(container, { childList: true, subtree: true });
  });

  root.render(
    <>
      <StaffOrderRow
        order={staffOrder(1, { status: "courier_picked_up", status_display: "Courier picked up" })}
        couriers={null}
        currency="USD"
        formatPrice={(amount, currency) => `${currency} ${amount}`}
        onStatusChange={vi.fn()}
        onCourierChange={vi.fn()}
        onCancel={vi.fn()}
      />
      <EffectProbe />
      <SlowCommit />
    </>,
  );
  await clicked;

  // The click landed between the row's first commit and its effects.
  expect(effectsPendingAtClick).toBe(true);
  await waitFor(() =>
    expect(getByRole(container, "button", { name: "Mark as delivered" })).toHaveFocus(),
  );
});
