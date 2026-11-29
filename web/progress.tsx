import type { Job } from "./api";

const phases = ["Topic", "Research", "Draft", "Review", "Publish"];

export function EditorialProgress({ job }: { job: Job }) {
  const counts = new Map(job.stages?.map((s) => [s.stage, s.count]));
  const approved = job.stage === "Publishing" || job.stage === "Published";
  const reached = [
    !!job.article_id,
    job.stage === "Writing" ||
      job.hasDraft ||
      counts.has("Writing") ||
      approved,
    counts.has("Writing") || counts.has("Editing"),
    approved,
    job.status === "completed",
  ];
  const next = reached.findIndex((v) => !v);
  const pass = (counts.get(job.stage) ?? 0) + 1;
  const activeLabel: Record<string, string> = {
    "Identifying topic": "Identifying the topic",
    Researching: job.hasDraft
      ? "Researching gaps in the draft"
      : job.broadening
        ? "Finding sources for gaps in the overview"
        : "Gathering and checking sources",
    Writing: "Writing the first draft",
    Reviewing: "Reviewing claims and citations",
    Editing: "Revising the draft",
    Publishing: "Preparing the published edition",
    "Finding a figure": "Looking for a photograph or diagram",
    Illustrating:
      job.kind === "figure"
        ? "Illustrating the selected passage"
        : "Illustrating the cover",
  };
  const description = activeLabel[job.stage] ?? job.stage;
  const elapsed = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(job.updated)) / 1000),
  );
  const time =
    elapsed < 60
      ? elapsed + "s"
      : Math.floor(elapsed / 60) + "m " + (elapsed % 60) + "s";
  if (job.stage === "Published" && !counts.has("Writing"))
    return <p>Existing volume found.</p>;
  return (
    <>
      {job.kind === "article" && (
        <ol className="milestones" aria-label="Publication milestones">
          {phases.map((name, i) => (
            <li
              key={name}
              className={reached[i] ? "reached" : i === next ? "current" : ""}
              aria-current={i === next ? "step" : undefined}
            >
              <span>{name}</span>
              <span className="sr-only">
                {reached[i]
                  ? ", complete"
                  : i === next
                    ? ", current milestone"
                    : ", pending"}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="current-work">
        <strong role="status">
          {job.status === "queued" ? "Queued · " + description : description}
        </strong>
        {pass > 1 &&
          ["Reviewing", "Editing", "Researching"].includes(job.stage) && (
            <span>Pass {pass}</span>
          )}
        {job.sources > 0 && (
          <span>
            {job.sources} checked {job.sources === 1 ? "source" : "sources"}
          </span>
        )}
        {job.status === "running" && Number.isFinite(elapsed) && (
          <span>{time} elapsed this stage</span>
        )}
        {job.typicalMs !== undefined && (
          <span>
            Recent median {Math.max(1, Math.round(job.typicalMs / 1000))}s for
            this stage
          </span>
        )}
      </p>
    </>
  );
}
