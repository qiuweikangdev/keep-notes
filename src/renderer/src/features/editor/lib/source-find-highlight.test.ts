import { expect, it, vi } from "vitest";
import { revealSourceSelection } from "./source-find-highlight";

it("reveals a wrapped source hit without taking focus and clears the mirror on edit", () => {
  const input = document.createElement("input");
  const source = document.createElement("textarea");
  source.value = "intro\nneedle";
  document.body.append(input, source);
  input.focus();
  Object.defineProperty(source, "clientHeight", { value: 400 });
  const top = vi
    .spyOn(HTMLElement.prototype, "offsetTop", "get")
    .mockReturnValue(1200);
  try {
    const clear = revealSourceSelection(source, 6, 12);
    expect(input).toHaveFocus();
    expect(source.scrollTop).toBe(1000);
    expect(
      document.querySelector("[data-source-find-highlight]"),
    ).toHaveTextContent("needle");
    source.focus();
    expect(document.querySelector("[data-source-find-highlight]")).toBeNull();
    clear();
  } finally {
    top.mockRestore();
    document.body.replaceChildren();
  }
});
