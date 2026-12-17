// The Environment order (GLOSSARY.md): applying it to the names the files define, and
// editing it (moves among the names a folder shows, add, rename, duplicate placement).
import { describe, expect, it } from "vitest";
import { fullOrder, moveName, orderedNames, placeName, renameName } from "./envOrder";

describe("orderedNames", () => {
  it("puts the names the order includes first, in its order, then the rest first-found", () => {
    expect(orderedNames(["local", "staging", "prod", "qa"], ["prod", "local"])).toEqual(["prod", "local", "staging", "qa"]);
  });
  it("skips names in the order that are missing from the files", () => {
    expect(orderedNames(["local", "staging"], ["gone", "staging", "local"])).toEqual(["staging", "local"]);
  });
  it("keeps the first of a name the order repeats", () => {
    expect(orderedNames(["local", "staging"], ["staging", "local", "staging"])).toEqual(["staging", "local"]);
  });
  it("is the names as found with no order", () => {
    expect(orderedNames(["local", "staging"], [])).toEqual(["local", "staging"]);
  });
});

describe("fullOrder", () => {
  it("keeps names missing from the files in their places and appends the names the order lacks", () => {
    expect(fullOrder(["local", "staging", "qa"], ["prod", "gone", "local"])).toEqual(["prod", "gone", "local", "staging", "qa"]);
  });
  it("drops a repeated name", () => {
    expect(fullOrder(["local"], ["local", "prod", "local"])).toEqual(["local", "prod"]);
  });
});

describe("moveName", () => {
  const order = ["local", "staging", "prod", "qa"];
  it("moves a name when every name is shown", () => {
    expect(moveName(order, order, "qa", 0)).toEqual(["qa", "local", "staging", "prod"]);
    expect(moveName(order, order, "local", 2)).toEqual(["staging", "prod", "local", "qa"]);
  });
  it("rearranges only the shown names, in the slots they held; the others keep their places", () => {
    expect(moveName(order, ["local", "qa"], "qa", 0)).toEqual(["qa", "staging", "prod", "local"]);
    expect(moveName(order, ["staging", "prod", "qa"], "staging", 2)).toEqual(["local", "prod", "qa", "staging"]);
  });
  it("clamps the target to the shown list", () => {
    expect(moveName(order, ["local", "qa"], "local", 9)).toEqual(["qa", "staging", "prod", "local"]);
  });
  it("gives the same order back when the name isn't shown or doesn't move", () => {
    expect(moveName(order, ["local", "qa"], "prod", 0)).toBe(order);
    expect(moveName(order, order, "staging", 1)).toBe(order);
  });
});

describe("placeName", () => {
  it("puts a name right after another", () => {
    expect(placeName(["local", "staging", "prod"], "local copy", "local")).toEqual(["local", "local copy", "staging", "prod"]);
  });
  it("appends a name with nothing to follow, or one the order lacks", () => {
    expect(placeName(["local", "staging"], "dev", null)).toEqual(["local", "staging", "dev"]);
    expect(placeName(["local", "staging"], "dev", "gone")).toEqual(["local", "staging", "dev"]);
  });
  it("takes the name out of where it was", () => {
    expect(placeName(["dev", "local", "staging"], "dev", "staging")).toEqual(["local", "staging", "dev"]);
  });
});

describe("renameName", () => {
  it("renames in place", () => {
    expect(renameName(["prod", "local", "staging"], "local", "dev")).toEqual(["prod", "dev", "staging"]);
  });
  it("takes the new name out of anywhere else", () => {
    expect(renameName(["prod", "local", "dev"], "local", "dev")).toEqual(["prod", "dev"]);
  });
  it("appends the new name when the old one isn't in the order", () => {
    expect(renameName(["prod", "local"], "qa", "dev")).toEqual(["prod", "local", "dev"]);
  });
});
