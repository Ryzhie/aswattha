import { describe, expect, it } from "vitest";
import { updateScrollFade } from "../scrollFade";

function scroller(scrollTop: number, clientHeight: number, scrollHeight: number) {
  return { scrollTop, clientHeight, scrollHeight, dataset: {} as Record<string, string> } as unknown as HTMLElement;
}

describe("scroll-edge fade", () => {
  it("fades only the bottom at the top of a long page", () => {
    const el = scroller(0, 500, 1200);
    updateScrollFade(el);
    expect(el.dataset.fadeTop).toBe("false");
    expect(el.dataset.fadeBottom).toBe("true");
  });

  it("fades both edges in the middle", () => {
    const el = scroller(200, 500, 1200);
    updateScrollFade(el);
    expect(el.dataset.fadeTop).toBe("true");
    expect(el.dataset.fadeBottom).toBe("true");
  });

  it("releases both edges when the page fits and at the end", () => {
    const fits = scroller(0, 500, 500);
    updateScrollFade(fits);
    expect(fits.dataset.fadeTop).toBe("false");
    expect(fits.dataset.fadeBottom).toBe("false");
    const end = scroller(700, 500, 1200);
    updateScrollFade(end);
    expect(end.dataset.fadeTop).toBe("true");
    expect(end.dataset.fadeBottom).toBe("false");
  });
});
