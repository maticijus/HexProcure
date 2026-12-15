import { describe, it, expect } from "vitest";
import {
  assertArchivable,
  assertValidParent,
  type CategoryNode,
} from "./categories";

const top: CategoryNode = { id: "it", name: "IT", parentId: null, archived: false };
const child: CategoryNode = { id: "hw", name: "Hardware", parentId: "it", archived: false };
const other: CategoryNode = { id: "fac", name: "Facilities", parentId: null, archived: false };
const tree = [top, child, other];

describe("assertValidParent", () => {
  it("accepts a top-level node and a child of a top-level parent", () => {
    expect(() => assertValidParent(tree, null, null)).not.toThrow();
    expect(() => assertValidParent(tree, null, "it")).not.toThrow();
    expect(() => assertValidParent(tree, "fac", "it")).not.toThrow();
  });

  it("rejects a third level", () => {
    expect(() => assertValidParent(tree, null, "hw")).toThrow(/at most two levels/);
  });

  it("rejects moving a node that has children below another parent", () => {
    expect(() => assertValidParent(tree, "it", "fac")).toThrow(/has children/);
  });

  it("rejects self as parent and a child as the parent of its own parent", () => {
    expect(() => assertValidParent(tree, "it", "it")).toThrow(/own parent/);
    expect(() => assertValidParent(tree, "it", "hw")).toThrow(/at most two levels|has children/);
  });

  it("rejects unknown and archived parents", () => {
    expect(() => assertValidParent(tree, null, "nope")).toThrow(/Parent category not found/);
    const archived = [{ ...top, archived: true }, child];
    expect(() => assertValidParent(archived, null, "it")).toThrow(/archived/);
  });
});

describe("assertArchivable", () => {
  it("blocks archiving a node with active children only", () => {
    expect(() => assertArchivable(tree, "it")).toThrow(/active subcategories/);
    expect(() => assertArchivable([top, { ...child, archived: true }], "it")).not.toThrow();
    expect(() => assertArchivable(tree, "hw")).not.toThrow();
  });
});
