import { describe, expect, it } from "vitest";
import { cellCommand, cellName, exportUrls, googleFile, parseCell, parseCsv, sheetTotals, shows, toNumber } from "../../src/lib/google-files";

describe("Google files", () => {
  it("knows a file from its address, keeps the account and the open sheet, and leaves other pages alone", () => {
    expect(exportUrls(googleFile("https://docs.google.com/spreadsheets/u/1/d/1AbC-x/edit?gid=0#gid=77&range=B2")!)[0]).toBe("https://docs.google.com/spreadsheets/u/1/d/1AbC-x/export?format=csv&gid=77");
    expect(exportUrls(googleFile("https://docs.google.com/document/d/xyz/edit?tab=t.0")!)).toEqual(["https://docs.google.com/document/d/xyz/export?format=txt&tab=t.0"]);
    expect(googleFile("https://docs.google.com/presentation/d/xyz/edit#slide=id.p")?.kind).toBe("presentation");
    for (const url of ["https://docs.google.com/document/u/0/", "https://docs.google.com/document/d/e/2PACX/pub", "https://docs.google.com.evil.example/document/d/x/edit", "https://docs.google.com/forms/d/x/viewform", "", undefined])
      expect(googleFile(url)).toBeNull();
  });

  it("reads CSV as Sheets writes it, and names cells", () => {
    expect(parseCsv('a,"b, ""c""\nd",\n1,2,3\n,,\n')).toEqual([["a", 'b, "c"\nd', ""], ["1", "2", "3"]]);
    expect([cellName(0, 0), cellName(25, 9), cellName(26, 0), cellName(701, 0)]).toEqual(["A1", "Z10", "AA1", "ZZ1"]);
    expect(parseCell("aa10")).toEqual({ column: 26, row: 9 });
    expect(parseCell("A0")).toBeNull();
  });

  it("adds up in code: totals and by category, without counting a Total row twice or mistaking dates for numbers", () => {
    expect([toNumber("$1,200.50"), toNumber("(30)"), toNumber("-4%"), toNumber("12/5/2026"), toNumber("1,2")]).toEqual([1200.5, -30, -4, null, null]);
    const lines = sheetTotals(parseCsv("Date,Kind,Cost\n1/2/2026,Food,10\n1/3/2026,food,2.5\n1/4/2026,Rent,100\nTotal,,112.5"));
    expect(lines[0]).toContain("Column C (Cost): 3 numbers, sum 112.5");
    expect(lines).toContain("C (Cost) added up by B (Kind): Food 12.5; Rent 100");
  });

  it("gives no total rather than a wrong one, and knows when a cell shows what was written", () => {
    expect(sheetTotals(parseCsv("Item,Cost\nRent,1000\nFood,500\nTotal expenses,1500"))[0]).toContain("2 numbers, sum 1500");
    expect(sheetTotals(parseCsv("Item,Preis\nMiete,1.000\nEssen,500\nBus,20"))).toEqual([]);
    expect(sheetTotals(parseCsv("Date,What,Cost\n1/1/26,Rent,1000\n1/2/26,Food,500\n1/31/26,Total,1500"))[0]).toContain("2 numbers, sum 1500");
    expect(sheetTotals(parseCsv("Shop,Cost\nAldi,20\nTotal Wine,30\nLidl,10"))[0]).toContain("3 numbers, sum 60");
    expect(shows("1,201", "1200.50", "")).toBe(true);
    expect(shows("1,205", "1200.50", "")).toBe(false);
    expect(shows("$1,200", "1200", "")).toBe(true);
    expect(shows("1/5/2026", "2026-01-05", "")).toBe(true);
    expect(shows("300", "=SUM(A1:A2)", "")).toBe(true);
    expect(shows("Pizza", "Coffee", "Tea")).toBe(false);
    expect(shows("", "Coffee", "")).toBe(false);
  });

  it("hears cells the way recognizers write them, and nothing that isn't about a cell", () => {
    const cases: [string, object | null][] = [
      ["Put 1200 in B2.", { do: "put", cell: "B2", value: "1200" }],
      ["put milk in a five", { do: "put", cell: "A5", value: "milk" }],
      ["set cell C3 to paid", { do: "put", cell: "C3", value: "paid", replace: true }],
      ["go to cell be five", { do: "go", cell: "B5" }],
      ["what's in b 5?", { do: "read", cell: "B5" }],
      ["next cell", { do: "move", key: "ArrowRight" }],
      ["go to walmart", null],
      ["change it to 5", null],
      ["scroll down", null],
      ["write a letter to my mom", null],
      ["put it in the cart", null],
      // About a cell, not what goes in it: for the AI.
      ["put it in B2", null],
      ["put the total in B10", null],
      ["put today's date in A1", null],
      ["change B2 to a percentage", null],
      ["set B2 to bold", null],
      ["set B2 to the sum of A1 to A5", null],
      ["put 5 in b3 and 6 in b4", null],
      ["type meet me at a ten", null],
      ["set B4 to B2 minus B3", null],
      ["set B2 to blank", null],
      ["put 10 percent of B2 in C2", null],
      ["put all of them in B2", null],
      ["type 500 in B2", { do: "put", cell: "B2", value: "500" }],
      ["type 500 in cell be two", { do: "put", cell: "B2", value: "500" }],
      ["type I'll see you in a few", null],
      ["set B2 to =sum(a1:a5)", { do: "put", cell: "B2", value: "=sum(a1:a5)", replace: true }],
      ["put Salt and pepper in A3", { do: "put", cell: "A3", value: "Salt and pepper" }],
    ];
    for (const [said, want] of cases) expect(cellCommand(said), said).toEqual(want);
  });
});
