import type { StaticViewerProps } from "./viewer/viewer-config";
import { fmtInt, fmtPct, Metric, MetricRow, scoreTone, Section } from "./kit";

/** Conformance fitness summary. Local view-model; structurally assignable to/from the generated
 *  `@r4pm/client` `FitnessResult` (the studio adapter pins that mapping). */
export interface FitnessResult {
  log_fitness: number;
  average_fitness: number;
  perfectly_fitting_frac: number;
  total_costs: number;
}

/** A {@link FitnessResult} with any field left out: the tile of a missing field is not shown. */
export type FitnessInput = Partial<FitnessResult>;

export function FitnessView({ data }: StaticViewerProps<FitnessResult | FitnessInput>) {
  return (
    <div style={{ width: "100%", height: "100%", overflow: "auto", padding: 16 }}>
      <Section
        title="Alignment fitness"
        subtitle="How well the traces fit the model, from optimal alignments"
      >
        <FitnessMetrics data={data} />
      </Section>
    </div>
  );
}

/** The fitness numbers as metric tiles, shared by the conformance views. A missing field has no
 *  tile. */
export function FitnessMetrics({ data }: { data: FitnessResult | FitnessInput }) {
  const { average_fitness, log_fitness, perfectly_fitting_frac, total_costs } = data;
  return (
    <MetricRow>
      {average_fitness != null && (
        <Metric
          label="Trace fitness"
          value={fmtPct(average_fitness)}
          progress={average_fitness}
          tone={scoreTone(average_fitness)}
          hint="average over traces"
        />
      )}
      {log_fitness != null && (
        <Metric
          label="Log fitness"
          value={fmtPct(log_fitness)}
          progress={log_fitness}
          tone={scoreTone(log_fitness)}
        />
      )}
      {perfectly_fitting_frac != null && (
        <Metric
          label="Fitting traces"
          value={fmtPct(perfectly_fitting_frac)}
          progress={perfectly_fitting_frac}
          tone={scoreTone(perfectly_fitting_frac)}
          hint="without any deviation"
        />
      )}
      {total_costs != null && (
        <Metric label="Total cost" value={fmtInt(total_costs)} hint="of all deviations" />
      )}
    </MetricRow>
  );
}
