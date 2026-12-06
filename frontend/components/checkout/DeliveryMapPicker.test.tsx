// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import DeliveryMapPicker, { type DeliveryMapValue } from "../DeliveryMapPicker";

vi.mock("leaflet", () => {
  const map = {
    setView: vi.fn(() => map),
    on: vi.fn(),
    remove: vi.fn(),
    invalidateSize: vi.fn(),
  };
  return {
    map: vi.fn(() => map),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    control: {
      // Builds the two buttons the way Leaflet 1.9 does: a title and a matching aria-label.
      zoom: vi.fn((options: { zoomInTitle: string; zoomOutTitle: string }) => {
        const container = document.createElement("div");
        for (const [className, title] of [
          ["leaflet-control-zoom-in", options.zoomInTitle],
          ["leaflet-control-zoom-out", options.zoomOutTitle],
        ]) {
          const button = document.createElement("a");
          button.className = className;
          button.title = title;
          button.setAttribute("aria-label", title);
          container.append(button);
        }
        const control = { addTo: vi.fn(() => control), getContainer: () => container };
        return control;
      }),
    },
    divIcon: vi.fn(() => ({})),
    marker: vi.fn(() => ({ addTo: vi.fn().mockReturnThis(), setLatLng: vi.fn() })),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Harness({ onSubmit }: { onSubmit: () => void }) {
  const [value, setValue] = useState<DeliveryMapValue>({ address: "", lat: null, lng: null });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor="address">Delivery address</label>
      <DeliveryMapPicker value={value} onChange={setValue} inputId="address" />
      <output data-testid="value">{JSON.stringify(value)}</output>
      <button type="submit">Place order</button>
    </form>
  );
}

function pendingSearch() {
  let finish!: () => void;
  const search = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            ok: true,
            json: async () => [{ lat: "41.311", lon: "69.24", display_name: "Amir Temur 1" }],
          });
      }),
  );
  vi.stubGlobal("fetch", search);
  return { search, finish: () => finish() };
}

it("treats Enter in the search box as a search and blocks implicit form submission", async () => {
  const { search, finish } = pendingSearch();
  const submit = vi.fn();
  render(<Harness onSubmit={submit} />);
  const input = screen.getByRole("textbox", { name: "Delivery address" });
  fireEvent.change(input, { target: { value: "Amir Temur 1" } });

  expect(fireEvent.keyDown(input, { key: "Enter", code: "Enter" })).toBe(false);
  // A second Enter while the first search runs is still blocked but not re-sent.
  expect(fireEvent.keyDown(input, { key: "Enter", code: "Enter" })).toBe(false);
  expect(search).toHaveBeenCalledTimes(1);

  await act(async () => finish());
  await waitFor(() =>
    expect(JSON.parse(screen.getByTestId("value").textContent!)).toEqual({
      address: "Amir Temur 1",
      lat: 41.311,
      lng: 69.24,
    }),
  );
  expect(submit).not.toHaveBeenCalled();
});

it("leaves Enter alone while an input method is composing", () => {
  const { search } = pendingSearch();
  render(<Harness onSubmit={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "Delivery address" });
  fireEvent.change(input, { target: { value: "Toshkent" } });

  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(true);
  expect(search).not.toHaveBeenCalled();
});

/** Nominatim stand-in whose answers arrive only when the test releases them. */
function controlledSearch() {
  const calls: Array<{ url: string; signal?: AbortSignal; answer: (name: string) => void }> = [];
  const search = vi.fn(
    (url: string, init?: RequestInit) =>
      new Promise((resolve) => {
        calls.push({
          url,
          signal: init?.signal ?? undefined,
          answer: (name) =>
            resolve({
              ok: true,
              json: async () => [{ lat: "41.311", lon: "69.24", display_name: name }],
            }),
        });
      }),
  );
  vi.stubGlobal("fetch", search);
  return calls;
}

const currentValue = () => JSON.parse(screen.getByTestId("value").textContent!) as DeliveryMapValue;

it("keeps what the shopper typed after starting a search", async () => {
  const calls = controlledSearch();
  render(<Harness onSubmit={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "Delivery address" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "Amir Temur 1" } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
  fireEvent.change(input, { target: { value: "Amir Temur 1, apt 12" } });

  await act(async () => calls[0].answer("Amir Temur Avenue 1, Tashkent"));

  expect(input.value).toBe("Amir Temur 1, apt 12");
  expect(currentValue()).toEqual({ address: "Amir Temur 1, apt 12", lat: null, lng: null });
});

it("applies only the newest of several searches", async () => {
  const calls = controlledSearch();
  render(<Harness onSubmit={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "Delivery address" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "Yunusobod 19" } });
  fireEvent.click(screen.getByRole("button", { name: "Find" }));
  fireEvent.change(input, { target: { value: "Chilonzor 5" } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
  expect(calls).toHaveLength(2);
  expect(calls[0].signal?.aborted).toBe(true);

  await act(async () => calls[1].answer("Chilonzor 5, Tashkent"));
  await act(async () => calls[0].answer("Yunusobod 19, Tashkent"));

  expect(input.value).toBe("Chilonzor 5, Tashkent");
  expect(currentValue()).toEqual({ address: "Chilonzor 5, Tashkent", lat: 41.311, lng: 69.24 });
});

it("aborts the search and changes nothing once the picker is closed", async () => {
  const calls = controlledSearch();
  const onChange = vi.fn();
  const { rerender } = render(
    <DeliveryMapPicker value={{ address: "", lat: null, lng: null }} onChange={onChange} />,
  );
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "Amir Temur 1" } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
  onChange.mockClear();

  rerender(<p>Typed address mode</p>);
  expect(calls[0].signal?.aborted).toBe(true);
  await act(async () => calls[0].answer("Amir Temur Avenue 1"));

  expect(onChange).not.toHaveBeenCalled();
});

it("lets a pin dropped on the map win over a search still in flight", async () => {
  const calls = controlledSearch();
  render(<Harness onSubmit={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "Delivery address" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "Amir Temur 1" } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter" });

  const leaflet = await import("leaflet");
  await waitFor(() => expect(leaflet.map).toHaveBeenCalled());
  const map = vi.mocked(leaflet.map).mock.results.at(-1)!.value as {
    on: ReturnType<typeof vi.fn>;
  };
  const onClick = map.on.mock.calls.filter(([name]) => name === "click").at(-1)![1] as (event: {
    latlng: { lat: number; lng: number };
  }) => void;
  act(() => onClick({ latlng: { lat: 41.2, lng: 69.1 } }));
  expect(calls[0].signal?.aborted).toBe(true);

  await act(async () => calls[0].answer("Somewhere else entirely"));

  expect(currentValue()).toEqual({ address: "Amir Temur 1", lat: 41.2, lng: 69.1 });
  expect(input.value).toBe("Amir Temur 1");
});

it.each([
  ["EN", "Zoom in", "Zoom out"],
  ["RU", "Приблизить", "Отдалить"],
  ["UZ", "Yaqinlashtirish", "Uzoqlashtirish"],
] as const)(
  "titles the zoom buttons in %s instead of Leaflet's English",
  async (language, zoomIn, zoomOut) => {
    const { copy } = await import("@/lib/i18n");
    const leaflet = await import("leaflet");
    vi.mocked(leaflet.control.zoom).mockClear();
    render(
      <DeliveryMapPicker
        value={{ address: "", lat: null, lng: null }}
        onChange={vi.fn()}
        labels={copy[language].checkout.map}
      />,
    );

    await waitFor(() =>
      expect(leaflet.control.zoom).toHaveBeenCalledWith({
        zoomInTitle: zoomIn,
        zoomOutTitle: zoomOut,
      }),
    );
    expect(vi.mocked(leaflet.map).mock.calls.at(-1)![1]).toMatchObject({ zoomControl: false });
  },
);

it("renames the zoom buttons when the shopper switches language on the open map", async () => {
  const { copy } = await import("@/lib/i18n");
  const leaflet = await import("leaflet");
  vi.mocked(leaflet.control.zoom).mockClear();
  const value = { address: "", lat: null, lng: null };
  const onChange = vi.fn();
  const { rerender } = render(
    <DeliveryMapPicker value={value} onChange={onChange} labels={copy.EN.checkout.map} />,
  );
  await waitFor(() => expect(leaflet.control.zoom).toHaveBeenCalled());
  const container = vi.mocked(leaflet.control.zoom).mock.results.at(-1)!.value.getContainer();
  const zoomIn = container.querySelector(".leaflet-control-zoom-in")!;
  const zoomOut = container.querySelector(".leaflet-control-zoom-out")!;
  expect(zoomIn.getAttribute("aria-label")).toBe("Zoom in");

  rerender(<DeliveryMapPicker value={value} onChange={onChange} labels={copy.RU.checkout.map} />);
  expect(zoomIn.getAttribute("title")).toBe("Приблизить");
  expect(zoomIn.getAttribute("aria-label")).toBe("Приблизить");
  expect(zoomOut.getAttribute("title")).toBe("Отдалить");
  expect(zoomOut.getAttribute("aria-label")).toBe("Отдалить");
  // The map itself was not rebuilt for the new language.
  expect(leaflet.control.zoom).toHaveBeenCalledTimes(1);
});
