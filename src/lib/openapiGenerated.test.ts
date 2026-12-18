// After Generate in the Import wizard: which environment the workspace uses, and the
// success toast that says what was written (demo polish of #395, findings 4.1 and 4.2).
import { describe, expect, it } from "vitest";
import { environmentAfterImport, generatedMessage } from "./openapiGenerated";

describe("the environment to use after an import", () => {
  const written = ["production", "local-development"];

  it("is the import's first when none is selected", () => {
    expect(environmentAfterImport(null, written)).toBe("production");
  });

  it("is the import's first when the selected one isn't one the import wrote", () => {
    expect(environmentAfterImport("local", written)).toBe("production");
  });

  it("stays on the selected one when the import wrote its base URL there", () => {
    expect(environmentAfterImport("local-development", written)).toBeNull();
  });

  it("is the import's first when the selected one the import wrote lacks the base URL variable", () => {
    expect(environmentAfterImport("local-development", written, (env) => env !== "local-development")).toBe("production");
  });

  it("stays as it is when the import wrote no environment", () => {
    expect(environmentAfterImport("local", [])).toBeNull();
    expect(environmentAfterImport(null, [])).toBeNull();
  });
});

describe("the toast after Generate", () => {
  it("names the count and the folder, and the environments it added", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production", "local-development", "eu"], fixed: false, switchedTo: null })).toBe(
      "Generated 5 requests in swagger-petstore · 3 environments added.",
    );
  });

  it("leaves out environments when none is new", () => {
    expect(generatedMessage({ requests: 1, folder: "pets", newEnvironments: [], fixed: false, switchedTo: null })).toBe("Generated 1 request in pets.");
  });

  it("says which environment it switched to", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production"], fixed: false, switchedTo: "production" })).toBe(
      "Generated 5 requests in swagger-petstore · 1 environment added. Now using production.",
    );
  });

  it("with a fixed URL, names the environment added for credentials", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["default"], fixed: true, switchedTo: null })).toBe(
      "Generated 5 requests in swagger-petstore · added a default environment for your credentials.",
    );
  });
});
