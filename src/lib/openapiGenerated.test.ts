// After Generate or Replace in the Import wizard: the environment the success toast offers
// to use, and the toast that says what was written (demo polish of #395, findings 4.1, 4.2,
// N2, N3 and N4).
import { describe, expect, it } from "vitest";
import { environmentAfterImport, generatedMessage, importWarnings } from "./openapiGenerated";

describe("the environment the toast offers after an import", () => {
  const written = ["production", "local-development"];

  it("is the import's first when none is selected", () => {
    expect(environmentAfterImport(null, written)).toBe("production");
  });

  it("is the import's first when the selected one isn't one the import wrote", () => {
    expect(environmentAfterImport("local", written)).toBe("production");
  });

  it("is none when the selected one is one the import wrote, with its base URL", () => {
    expect(environmentAfterImport("local-development", written)).toBeNull();
  });

  it("is the import's first when the selected one the import wrote lacks the base URL variable", () => {
    expect(environmentAfterImport("local-development", written, (env) => env !== "local-development")).toBe("production");
  });

  it("is none when the import wrote no environment", () => {
    expect(environmentAfterImport("local", [])).toBeNull();
    expect(environmentAfterImport(null, [])).toBeNull();
  });

  it("with a fixed URL and credentials, is the default environment that holds them", () => {
    expect(environmentAfterImport("local", ["default"])).toBe("default");
  });
});

describe("the toast after Generate", () => {
  it("names the count and the folder, and counts the environments it added", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production", "local-development", "eu"], fixed: false })).toBe(
      "Generated 5 requests in swagger-petstore · 3 environments added.",
    );
  });

  it("names the one environment it added", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production"], fixed: false })).toBe(
      "Generated 5 requests in swagger-petstore · production added.",
    );
  });

  it("leaves out environments when none is new", () => {
    expect(generatedMessage({ requests: 1, folder: "pets", newEnvironments: [], fixed: false })).toBe("Generated 1 request in pets.");
  });

  it("doesn't say an environment is in use: that is the toast's action, not something done", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production"], fixed: false })).not.toMatch(/using/i);
  });

  it("with a fixed URL, names the environment added for credentials", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["default"], fixed: true })).toBe(
      "Generated 5 requests in swagger-petstore · added a default environment for your credentials.",
    );
  });
});

describe("the toast after Replace", () => {
  it("says the import was replaced, with the environments that are new, as the footer counts them", () => {
    expect(generatedMessage({ requests: 3, folder: "swagger-petstore", newEnvironments: ["staging"], fixed: false, replaced: true })).toBe(
      "Replaced the import in swagger-petstore: 3 requests · staging added.",
    );
  });

  it("leaves out environments when none is new", () => {
    expect(generatedMessage({ requests: 1, folder: "pets", newEnvironments: [], fixed: false, replaced: true })).toBe("Replaced the import in pets: 1 request.");
  });
});

describe("the warning toast after an import", () => {
  const redirect = 'Auth configuration "petstore_auth" signs in through the redirect URL http://localhost:8765/callback: register it with the identity provider';

  it("is the one warning itself, with no count in front", () => {
    expect(importWarnings([redirect])).toBe(redirect + ".");
  });

  it("with several, is the first, and how many more", () => {
    expect(importWarnings([redirect, "Two", "Three"])).toBe(`${redirect}. And 2 more warnings.`);
    expect(importWarnings([redirect, "Two"])).toBe(`${redirect}. And 1 more warning.`);
  });
});
