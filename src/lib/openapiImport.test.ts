// The Import wizard's Output folder, shown relative to the workspace, and its load errors in plain words.
import { describe, expect, it } from "vitest";
import { friendlyLoadError, outputFolder, shownFolder } from "./openapiImport";

describe("outputFolder", () => {
  it("resolves a folder typed relative to the workspace", () => {
    expect(outputFolder("/demo", "swagger-petstore")).toEqual({ path: "/demo/swagger-petstore", inside: true });
    expect(outputFolder("/demo", " apis/petstore/ ")).toEqual({ path: "/demo/apis/petstore", inside: true });
  });

  it("takes an absolute folder as it is, without its trailing slash or dot segments", () => {
    expect(outputFolder("/demo", "/demo/swagger-petstore/")).toEqual({ path: "/demo/swagger-petstore", inside: true });
    expect(outputFolder("/demo", "/demo/api/../swagger-petstore")).toEqual({ path: "/demo/swagger-petstore", inside: true });
    expect(outputFolder("/demo", "./a/./b")).toEqual({ path: "/demo/a/b", inside: true });
  });

  it("says when the folder is outside the workspace", () => {
    expect(outputFolder("/demo", "/tmp/petstore")).toEqual({ path: "/tmp/petstore", inside: false });
    expect(outputFolder("/demo", "../petstore")).toEqual({ path: "/petstore", inside: false });
    expect(outputFolder("/demo", "/demo-other/x").inside).toBe(false);
    // The workspace's own folder isn't a folder inside it.
    expect(outputFolder("/demo", "/demo").inside).toBe(false);
  });

  it("is empty when nothing is typed", () => {
    expect(outputFolder("/demo", "  ")).toEqual({ path: "", inside: false });
  });

  it("keeps Windows separators", () => {
    expect(outputFolder("C:\\work\\demo", "apis\\petstore")).toEqual({ path: "C:\\work\\demo\\apis\\petstore", inside: true });
    expect(outputFolder("C:\\work\\demo", "C:\\work\\demo\\petstore\\")).toEqual({ path: "C:\\work\\demo\\petstore", inside: true });
    expect(outputFolder("C:\\work\\demo", "D:\\petstore").inside).toBe(false);
  });

  it("takes the folder as typed without a workspace", () => {
    expect(outputFolder(null, "/tmp/petstore/")).toEqual({ path: "/tmp/petstore", inside: true });
  });
});

describe("shownFolder", () => {
  it("is the folder relative to the workspace", () => {
    expect(shownFolder("/demo", "/demo/swagger-petstore")).toBe("swagger-petstore");
    expect(shownFolder("/demo", "/demo/apis/petstore")).toBe("apis/petstore");
    expect(shownFolder("C:\\work\\demo", "C:\\work\\demo\\petstore")).toBe("petstore");
  });

  it("is the whole path outside the workspace, or without one", () => {
    expect(shownFolder("/demo", "/tmp/petstore")).toBe("/tmp/petstore");
    expect(shownFolder(null, "/tmp/petstore")).toBe("/tmp/petstore");
  });
});

describe("friendlyLoadError", () => {
  it("says a missing file can't be found, without the OS's error number", () => {
    expect(friendlyLoadError("Could not read /demo/old/openapi.yaml: No such file or directory (os error 2)")).toBe("Can't find /demo/old/openapi.yaml.");
    expect(friendlyLoadError("Could not read C:\\specs\\api.json: The system cannot find the file specified. (os error 2)")).toBe("Can't find C:\\specs\\api.json.");
  });

  it("says a file that can't be opened isn't readable", () => {
    expect(friendlyLoadError("Could not read /etc/secret.yaml: Permission denied (os error 13)")).toBe("Can't open /etc/secret.yaml: permission denied.");
  });

  it("drops the OS's error number from any other message", () => {
    expect(friendlyLoadError("Could not fetch https://x.example/openapi.json: Connection refused (os error 61)")).toBe("Could not fetch https://x.example/openapi.json: Connection refused");
  });

  it("leaves other messages as they are", () => {
    expect(friendlyLoadError("This isn't an OpenAPI document")).toBe("This isn't an OpenAPI document");
  });
});
