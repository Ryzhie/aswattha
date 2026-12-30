import { describe, expect, it } from "vitest";
import { splitSentences } from "../sentences";

describe("splitSentences", () => {
  it("splits basic sentences", () => {
    expect(splitSentences("First sentence. Second one! Third? Done.")).toEqual([
      "First sentence.",
      "Second one!",
      "Third?",
      "Done.",
    ]);
    expect(splitSentences("  ")).toEqual([]);
    expect(splitSentences("No terminator")).toEqual(["No terminator"]);
  });

  it("keeps marks, links and code intact", () => {
    const text =
      "He said [[Alpha|hello]]. Then **bold.** Next `code. inside` and [a link. here](https://x.test/a.b). Last.";
    expect(splitSentences(text)).toEqual([
      "He said [[Alpha|hello]].",
      "Then **bold.**",
      "Next `code. inside` and [a link. here](https://x.test/a.b).",
      "Last.",
    ]);
  });

  it("does not split decimals, abbreviations or ellipses", () => {
    expect(splitSentences("Pi is 3.14 today. Yes.")).toEqual(["Pi is 3.14 today.", "Yes."]);
    expect(splitSentences("Dr. Smith met Mr. Jones, e.g. at noon. They left.")).toEqual([
      "Dr. Smith met Mr. Jones, e.g. at noon.",
      "They left.",
    ]);
    expect(splitSentences("Wait... what? Really.")).toEqual(["Wait... what?", "Really."]);
  });

  it("keeps closing quotes with the sentence", () => {
    expect(splitSentences('He said "stop." Then he left.')).toEqual(['He said "stop."', "Then he left."]);
  });
});
