// Deterministic simulation loaded only by tests. Never configured in the worker.
import type { Provider } from "../server/queue.ts";
export const usage = {
  input: 100,
  output: 25,
  cached: 10,
  searches: 0,
  images: 0,
  cost: 0.001,
};
export const paragraph = {
  text: "This passage exists only in the integration test.",
  citations: [1],
};
export const fixture: Provider = {
  reserveCost: () => 0.02,
  async perform(stage, input, hooks) {
    hooks.sent("resp_fixture");
    let data;
    switch (stage) {
      case "Identifying topic": {
        const mercury = input.query === "Mercury";
        const title = mercury
          ? input.choice || "Mercury"
          : input.query.includes("time")
            ? "Gravitational Time Dilation"
            : "Riemann Hypothesis";
        data = {
          title,
          category: "Test fixture",
          action:
            mercury && !input.choice
              ? "clarify"
              : input.query.startsWith("expand")
                ? "expand"
                : input.candidates.some((a: any) => a.title === title)
                  ? "revisit"
                  : "create",
          choices: mercury ? ["Mercury (planet)", "Mercury (element)"] : [],
        };
        break;
      }
      case "Researching":
        data = {
          brief: "Simulated research only",
          sources: [
            {
              url: "https://example.org/fixture",
              title: "Demonstration fixture",
              domain: "example.org",
              retrieved: new Date().toISOString(),
            },
          ],
        };
        break;
      case "Writing":
      case "Editing":
        data = {
          summary: "Demonstration fixture only.",
          summaryCitations: [1],
          sections: [{ heading: "Example", paragraphs: [paragraph] }],
          related: ["Gravitational Time Dilation"],
        };
        break;
      case "Reviewing":
        data = {
          approved: !!input.corrections,
          issues: input.corrections ? [] : ["Revise the example paragraph"],
        };
        break;
      case "Illustrating":
        data = {
          webp: Buffer.from(
            "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
            "base64",
          ),
        };
        break;
      default:
        throw Error("unexpected stage");
    }
    return {
      data,
      usage: {
        ...usage,
        images: Number(stage === "Illustrating"),
        searches: Number(stage === "Researching"),
      },
    };
  },
};
