import { describe, expect, it } from "vitest";
import { freeSlug, slugify } from "../src/lib/slug.js";

describe("slugify", () => {
  it.each([
    ["Namaz Guide", "namaz-guide"],
    ["  Maqsad-e-Zindagi (Illustrated)  ", "maqsad-e-zindagi-illustrated"],
    ["Qur'an & Du’a", "quran-dua"],
    ["Café Attar 100 g", "cafe-attar-100-g"],
    ["نماز", ""],
  ])("turns %j into %j", (text, slug) => {
    expect(slugify(text)).toBe(slug);
  });

  it("cuts a long title without leaving a trailing hyphen", () => {
    expect(slugify(`${"a".repeat(79)} b`)).toBe("a".repeat(79));
  });
});

describe("freeSlug", () => {
  it("adds the first free number from 2", () => {
    expect(freeSlug("a", [])).toBe("a");
    expect(freeSlug("a", ["a"])).toBe("a-2");
    expect(freeSlug("a", ["a", "a-2", "a-4", "a-b"])).toBe("a-3");
  });
});
