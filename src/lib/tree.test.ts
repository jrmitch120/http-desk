import { describe, expect, it } from "vitest";
import { requestFiles } from "./tree";
import type { TreeNode } from "./types";

const file = (path: string): TreeNode => ({ name: path.split("/").pop()!, path, kind: "file" });
const dir = (path: string, children: TreeNode[]): TreeNode => ({ name: path.split("/").pop()!, path, kind: "dir", children });

describe("requestFiles", () => {
  it("lists only the Request files, in Explorer order, when other files sit beside them", () => {
    const tree = dir("/w", [
      dir("/w/api", [file("/w/api/body.json"), file("/w/api/Orders.REST"), file("/w/api/pre.js"), file("/w/api/users.http")]),
      file("/w/.env"),
      file("/w/http-client.env.json"),
      file("/w/root.http"),
    ]);
    expect(requestFiles(tree)).toEqual(["/w/api/Orders.REST", "/w/api/users.http", "/w/root.http"]);
  });

  it("lists a Request file itself, and nothing for another file", () => {
    expect(requestFiles(file("/w/a.http"))).toEqual(["/w/a.http"]);
    expect(requestFiles(file("/w/a.json"))).toEqual([]);
  });
});
