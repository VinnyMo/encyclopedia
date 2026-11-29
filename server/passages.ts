// Only remove trailing source markers backed by the passage's structured references.
export function prose(text: string, citations: number[]) {
  return text
    .replace(
      /\s*((?:\[\s*\d+(?:\s*,\s*\d+)*\s*\]\s*)+)([.!?]?)$/u,
      (original, markers: string, stop: string, offset: number) => {
        const prefix = text.slice(0, offset);
        if (!markers.match(/\d+/g)?.every((n) => citations.includes(Number(n))))
          return original;
        return /[.!?]$/.test(prefix) ? "" : stop;
      },
    )
    .trim();
}
const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
export function sentences(text: string) {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}
