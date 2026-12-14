import { describe, expect, it } from "vitest";
import { inWorkspace, samePath } from "./workspacePath";

describe("inWorkspace", () => {
  it("on Windows, finds a path in another letter case inside the workspace", () => {
    expect(inWorkspace(String.raw`C:\Users\Me\Proj`, String.raw`c:\users\me\PROJ\api\Pets.http`, "windows")).toBe(true);
    expect(inWorkspace(String.raw`C:\Users\Me\Proj`, "C:/USERS/me/proj/new.http", "windows")).toBe(true);
  });

  it("on Windows, still refuses a path outside the workspace, whatever its case", () => {
    expect(inWorkspace(String.raw`C:\Users\Me\Proj`, String.raw`C:\Users\Me\Other\a.http`, "windows")).toBe(false);
    expect(inWorkspace(String.raw`C:\Users\Me\Proj`, String.raw`c:\users\me\PROJ\..\Other\a.http`, "windows")).toBe(false);
    expect(inWorkspace(String.raw`C:\Users\Me\Proj`, String.raw`D:\Users\Me\Proj\a.http`, "windows")).toBe(false);
    expect(inWorkspace(String.raw`C:\Users\Me\Proj`, String.raw`C:\Users\Me\Proj`, "windows")).toBe(false);
  });

  it("on macOS and Linux, a path in another letter case is outside the workspace", () => {
    for (const os of ["mac", "linux"] as const) {
      expect(inWorkspace("/home/me/proj", "/home/me/proj/api/pets.http", os)).toBe(true);
      expect(inWorkspace("/home/me/proj", "/home/me/PROJ/api/pets.http", os)).toBe(false);
      expect(inWorkspace("/home/me/proj", "/home/me/proj/../other/a.http", os)).toBe(false);
      expect(inWorkspace("/home/me/proj", "home/me/proj/a.http", os)).toBe(false);
    }
  });
});

describe("samePath", () => {
  it("on Windows, two spellings of one path in different case or separators are the same path", () => {
    expect(samePath(String.raw`C:\Proj\api\Pets.http`, "c:/proj/API/pets.http", "windows")).toBe(true);
    expect(samePath(String.raw`C:\Proj\api\Pets.http`, String.raw`C:\Proj\api\Pet.http`, "windows")).toBe(false);
  });

  it("on macOS and Linux, paths are the same only as written", () => {
    expect(samePath("/proj/api/pets.http", "/proj/api/pets.http", "linux")).toBe(true);
    expect(samePath("/proj/api/Pets.http", "/proj/api/pets.http", "linux")).toBe(false);
    expect(samePath("/proj/api/Pets.http", "/proj/api/pets.http", "mac")).toBe(false);
  });
});
