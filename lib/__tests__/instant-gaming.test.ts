import { afterEach, describe, expect, it, vi } from "vitest";
import { editionLabel, fetchInstantGaming, searchUrl } from "@/lib/stores/instant-gaming";

describe("searchUrl", () => {
  it("targets the product search for Steam keys sold in Brazil", () => {
    const url = new URL(searchUrl("Code Vein II"));
    expect(url.origin + url.pathname).toBe("https://search.instant-gaming.com/search/products");
    expect(url.searchParams.get("q")).toBe("code vein ii");
    expect(url.searchParams.get("country")).toBe("BR");
    expect(url.searchParams.get("type")).toBe("Steam");
  });
});

describe("editionLabel", () => {
  it("returns the edition suffix of the same game", () => {
    expect(editionLabel("Code Vein II", "Code Vein II Deluxe Edition")).toBe("Deluxe Edition");
    expect(editionLabel("Fallout 4", "Fallout 4 Game of the Year Edition")).toBe(
      "Game of the Year Edition",
    );
  });

  it("rejects a different game sharing the prefix", () => {
    expect(editionLabel("Elden Ring", "Elden Ring Nightreign Deluxe Edition")).toBeNull();
    expect(editionLabel("Portal", "Portal 2")).toBeNull();
  });

  it("rejects the base game itself and unrelated titles", () => {
    expect(editionLabel("Code Vein II", "Code Vein II")).toBeNull();
    expect(editionLabel("Code Vein II", "Code Vein Deluxe Edition")).toBeNull();
  });
});

describe("fetchInstantGaming", () => {
  afterEach(() => vi.unstubAllGlobals());

  function doc(prod_id: number, name: string, price: number, extra: object = {}) {
    return {
      document: {
        prod_id,
        name,
        seo_name: name.toLowerCase().replace(/\s+/g, "-"),
        retail_currency: "EUR",
        currency_prices: { BRL: price },
        is_dlc: 0,
        ...extra,
      },
    };
  }

  it("picks the base game and lists its editions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("frankfurter")) return Response.json({ rates: { BRL: 6 } });
        return Response.json({
          found: 4,
          hits: [
            doc(21504, "Code Vein II Deluxe Edition", 49.37),
            doc(21503, "Code Vein II Ultimate Edition", 48.89),
            doc(21510, "Code Vein II Season Pass", 20, { is_dlc: 1 }),
            doc(21502, "Code Vein II", 29.89),
          ],
        });
      }),
    );

    const result = await fetchInstantGaming("Code Vein II");
    expect(result.price).toBe("R$ 179,34");
    expect(result.url).toContain("/21502-comprar-code-vein-ii/");
    expect(result.editions?.map((e) => e.name)).toEqual(["Deluxe Edition", "Ultimate Edition"]);
  });

  it("returns N/A when the search fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404 })),
    );
    expect(await fetchInstantGaming("Code Vein II")).toEqual({ price: "N/A", url: null });
  });
});
