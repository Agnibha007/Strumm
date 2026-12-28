import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import Landing from "./Landing";

test("landing page offers a way to log in and marks unwritten copy", () => {
  render(<Landing />);
  expect(screen.getByRole("link", { name: "LOG IN" }).getAttribute("href")).toBe("/login");
  expect(screen.getAllByText("[enter text here]").length).toBeGreaterThan(10);
});
