import { afterEach, describe, expect, it, vi } from "vitest";
import { sciteRelated, sciteStatements } from "./scite";

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

afterEach(() => vi.unstubAllGlobals());

describe("paid Scite API", () => {
  it("searches citation statements with the key and the stance", async () => {
    const fetched = answer({
      count: 42,
      hits: [
        {
          doi: "10.1000/a",
          title: "Lyrics and <em>reading</em>",
          authors: [{ family: "Souza", given: "A." }, { authorName: "L. Barbosa" }],
          year: 2023,
          journal: "J. Intell.",
          isOa: true,
          tally: { supporting: 3, contradicting: 1, mentioning: 20, citingPublications: 18 },
          editorialNotices: [{ status: "retracted" }],
          citations: [{ type: "contrasting", snippet: "In contrast to  [1], we found no effect.", section: "Discussion" }, { type: "mentioning", snippet: "" }],
        },
        { title: "no doi" },
      ],
    });
    vi.stubGlobal("fetch", fetched);
    const page = await sciteStatements("lyrics impair reading", "key-1", "contrasting");
    const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("https://api.scite.ai/api_partner/search?");
    expect(url).toContain("mode=citations");
    expect(url).toContain("citation_types=contrasting");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer key-1");
    expect(page.total).toBe(42);
    expect(page.papers).toEqual([
      {
        doi: "10.1000/a",
        title: "Lyrics and reading",
        authors: ["Souza, A.", "L. Barbosa"],
        year: 2023,
        journal: "J. Intell.",
        openAccess: true,
        tally: { supporting: 3, contradicting: 1, mentioning: 20, citingPublications: 18 },
        notices: ["retracted"],
        statements: [{ type: "contrasting", snippet: "In contrast to [1], we found no effect.", section: "Discussion" }],
      },
    ]);
  });

  it("asks for related papers by DOI", async () => {
    const fetched = answer([{ doi: "10.1000/b", title: "Related", year: 2020, isOa: false }]);
    vi.stubGlobal("fetch", fetched);
    const papers = await sciteRelated("10.1000/a", "key-1");
    expect((fetched.mock.calls[0] as unknown as [string])[0]).toBe("https://api.scite.ai/api_partner/recommend-papers/10.1000/a");
    expect(papers.map((p) => p.doi)).toEqual(["10.1000/b"]);
  });

  it("says so when Scite refuses the key", async () => {
    vi.stubGlobal("fetch", answer({ detail: "Invalid or expired API key" }, 401));
    await expect(sciteStatements("x", "bad")).rejects.toThrow(/refused the key/);
  });
});
