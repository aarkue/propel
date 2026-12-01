import type { Meta, StoryObj } from "@storybook/react-vite";
// Minimal example: what an external consumer imports.
import "@r4pm/components/styles.css";
import { inMemoryVariantTiming, VariantTimeProfileChart } from "@r4pm/components/charts";
import type { InMemoryVariant, StepTimeStats } from "@r4pm/components/charts";

const DAY = 86_400_000;

/** Step stats around a median (in days), with a spread that grows along the variant. */
function step(medianDays: number, spreadDays: number): StepTimeStats {
  const d = (x: number) => Math.max(0, x) * DAY;
  return {
    min_ms: d(medianDays - 2 * spreadDays),
    p10_ms: d(medianDays - 1.3 * spreadDays),
    p25_ms: d(medianDays - 0.6 * spreadDays),
    median_ms: d(medianDays),
    p75_ms: d(medianDays + 0.8 * spreadDays),
    p90_ms: d(medianDays + 1.8 * spreadDays),
    max_ms: d(medianDays + 4 * spreadDays),
    mean_ms: d(medianDays + 0.4 * spreadDays),
  };
}

/** Step stats of `cases` as the engine computes them: nearest-rank percentiles, and the median as
 *  the middle value or the mean of the middle two. */
function statsOf(cases: { elapsed_ms: number[] }[]): StepTimeStats[] {
  return (cases[0]?.elapsed_ms ?? []).map((_, s) => {
    const v = cases.map((c) => c.elapsed_ms[s]).sort((a, b) => a - b);
    const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
    const mid = Math.floor(v.length / 2);
    return {
      min_ms: v[0],
      p10_ms: q(0.1),
      p25_ms: q(0.25),
      median_ms: v.length % 2 === 0 ? (v[mid - 1] + v[mid]) / 2 : v[mid],
      p75_ms: q(0.75),
      p90_ms: q(0.9),
      max_ms: v[v.length - 1],
      mean_ms: v.reduce((a, b) => a + b, 0) / v.length,
    };
  });
}

/** `n` cases with cumulative, right-skewed waits of about `gapsDays` between steps (seeded). */
function sampleCases(prefix: string, n: number, gapsDays: number[]) {
  let state = 7;
  const rand = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  return Array.from({ length: n }, (_, c) => {
    let t = 0;
    const elapsed_ms = gapsDays.map((g) => {
      // Exponential around the mean gap, with a second mode for every fifth case.
      t += g * -Math.log(1 - rand()) * (c % 5 === 0 ? 1.8 : 0.8) * DAY;
      return t;
    });
    return { case_id: `${prefix}${100 + c}`, elapsed_ms };
  });
}

// Sample data shaped exactly like the binding's return types (compiler-checked). Stats and
// histograms come from the same cases, as in the engine; the last variant lists no cases, so its
// stats are hand-made and it has no distributions to show.
const casesA = sampleCases("A", 560, [0, 90, 20, 60, 390]);
const casesB = sampleCases("B", 300, [0, 8]);
const variants: InMemoryVariant[] = [
  {
    activities: [
      "Create Fine",
      "Send Fine",
      "Insert Fine Notification",
      "Add penalty",
      "Send for Credit Collection",
    ],
    num_cases: casesA.length,
    steps: statsOf(casesA),
    cases: casesA,
  },
  {
    activities: ["Create Fine", "Payment"],
    num_cases: casesB.length,
    steps: statsOf(casesB),
    cases: casesB,
  },
  {
    activities: ["Create Fine", "Send Fine"],
    num_cases: 120,
    steps: [step(0, 0), step(85, 15)],
    cases: [],
  },
];
const loaders = inMemoryVariantTiming(variants, { num_untimed_cases: 4 });

const meta = {
  title: "Viewers/Variant Time Profile",
  component: VariantTimeProfileChart,
  parameters: { frame: { mode: "canvas", height: 480 }, docs: { story: { inline: true } } },
} satisfies Meta<typeof VariantTimeProfileChart>;
export default meta;

export const Default: StoryObj = {
  name: "Variant Time Profile",
  render: () => <VariantTimeProfileChart {...loaders} />,
};
