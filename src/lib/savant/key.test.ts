import { afterEach, describe, expect, it, vi } from "vitest";
import { getClient, getScheduler, hasServerKey } from "./client";
import { describeError, errorResponse, isKeyError, keyFromRequest, SAVANT_KEY_HEADER, SavantKeyError } from "./key";

afterEach(() => vi.unstubAllEnvs());

describe("bring your own key", () => {
  it("reads the author's key from the request header", () => {
    const request = new Request("http://localhost/api", { headers: { [SAVANT_KEY_HEADER]: "  sk-author  " } });
    expect(keyFromRequest(request)).toBe("sk-author");
    expect(keyFromRequest(new Request("http://localhost/api"))).toBeUndefined();
    expect(keyFromRequest(new Request("http://localhost/api", { headers: { [SAVANT_KEY_HEADER]: "  " } }))).toBeUndefined();
  });

  it("uses the author's key before the server's", () => {
    vi.stubEnv("SUBQ_API_KEY", "sk-server");
    expect(getClient("sk-author").apiKey).toBe("sk-author");
    expect(getClient().apiKey).toBe("sk-server");
    expect(hasServerKey()).toBe(true);
  });

  it("keeps one client and one scheduler per key", () => {
    vi.stubEnv("SUBQ_API_KEY", "");
    expect(getClient("sk-a")).toBe(getClient("sk-a"));
    expect(getClient("sk-a")).not.toBe(getClient("sk-b"));
    expect(getScheduler("sk-a")).toBe(getScheduler("sk-a"));
    expect(getScheduler("sk-a")).not.toBe(getScheduler("sk-b"));
  });

  it("fails with a 401 when neither the request nor the server has a key", async () => {
    vi.stubEnv("SUBQ_API_KEY", "");
    expect(hasServerKey()).toBe(false);
    expect(() => getClient()).toThrow(SavantKeyError);
    const response = errorResponse(new SavantKeyError());
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: string }).error).toMatch(/No SubQ API key/);
  });

  it("tells a rejected key apart from other failures", () => {
    const rejected = Object.assign(new Error("401 invalid_api_key"), { status: 401 });
    expect(isKeyError(rejected)).toBe(true);
    expect(describeError(rejected)).toMatch(/rejected the API key/);
    const busy = Object.assign(new Error("503 overloaded"), { status: 503 });
    expect(isKeyError(busy)).toBe(false);
    expect(errorResponse(busy).status).toBe(502);
  });
});
