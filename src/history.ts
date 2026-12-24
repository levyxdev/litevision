import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./config-store.ts";
import type { Dirs } from "./dirs.ts";
import { withFileLock } from "./file-lock.ts";
import { isOwnProcessAlive } from "./processes.ts";
import type { MediaFacts } from "./media.ts";
import type { Requested } from "./protocols/parameter-guide.ts";
import type { Modality, ProviderErrorKind, ResumeHandle } from "./protocols/protocol.ts";

/**
 * The Job history, `jobs.jsonl`: append-only, one JSON record per line. A Job gets several records over its life
 * (running when it starts, running again once an asynchronous Provider accepts it, then completed or failed); the
 * latest one for an id is what it is now. Ratings are lines of their own: the latest for a Job, or for one result of it,
 * is its Rating now. So are Picks: the latest for a Comparison is its Pick now (ADR 0009).
 * Every read of the history goes through this module. Deleting Jobs rewrites it; every append and every rewrite holds
 * one machine-wide lock, so a record another litevision process appends meanwhile is never lost.
 */

/** The `generate_image`, `generate_video` or `generate_music` parameters of a Job, as recorded in the Job history. */
export interface JobParameters {
  /** Always 1 for a video or music Job, though a music Job may bring back several tracks. */
  n: number;
  /** Jobs recorded before ADR 0010 only: the `aspect_ratio` the Agent asked for. */
  aspectRatio?: string;
  /** Jobs recorded before ADR 0010 only: the size litevision chose and sent. */
  size?: { aspectRatio: string; width: number; height: number };
  /** What the final request asked for, as litevision read it (ADR 0010). Absent on Jobs recorded before. */
  requested?: Requested;
  /** Absolute paths of the reference images, and for a music Job of its reference sounds. */
  references: string[];
  /** Video Jobs recorded before ADR 0010 only: the length litevision chose, in seconds. */
  seconds?: number;
  /** Video Jobs recorded before ADR 0010 only: the resolution tier litevision chose. */
  resolution?: string;
  /** Video Jobs recorded before ADR 0010 only: true when the first frame decided the video's shape, so it was not checked. */
  followsFirstFrame?: true;
  /** Video Jobs only: absolute paths of the first and last frames, when given. */
  firstFrame?: string;
  lastFrame?: string;
  /** Absolute folder the Agent asked to save into, when it gave one. */
  outputPath?: string;
  /** What the Agent named the saved files, as it gave it; absent when it gave no name, and on Jobs recorded before. */
  name?: string;
  /** The options sent: `jobOptions` merged over `standingOptions`. */
  providerOptions: Record<string, unknown>;
  /** The Model's Standing Options when the Job started; absent when it had none. */
  standingOptions?: Record<string, unknown>;
  /** The Agent's own `provider_options` for this Job, as given; absent on Jobs recorded before. */
  jobOptions?: Record<string, unknown>;
}

/** One Job line of `jobs.jsonl`. */
export interface JobRecord {
  type: "job";
  id: string;
  createdAt: string;
  model: string;
  provider: string;
  protocol: string;
  modelId: string;
  /** Absent for Jobs recorded before videos existed, which are all image Jobs. */
  modality?: Modality;
  prompt: string;
  parameters: JobParameters;
  /** The id of the Comparison the Job was started in (ADR 0009); absent for a Job started on its own. */
  comparison?: string;
  /** The Job's Source Jobs, found when it started; absent when it has none, and on Jobs recorded before. */
  sourceJobs?: SourceJob[];
  /** So far, while the Job is running. */
  durationMs: number;
  files: string[];
  /** The content hash of each saved file, in the order of `files` (`sha256:` and the hex digest of its bytes); absent on Jobs recorded before. */
  hashes?: string[];
  outcome: "running" | "completed" | "failed";
  /** While running: the litevision process running it. Absent on Jobs recorded before, and once the Job has ended. */
  owner?: { pid: number };
  /** While running: what the Protocol needs to pick the Job back up after a restart; absent for synchronous Protocols. */
  resume?: ResumeHandle;
  /** What the Provider says a completed Job cost, in its own unit, when it says. */
  cost?: number;
  /** Music Jobs only: the lyrics and structure the Provider wrote, when it gives them. */
  lyrics?: string;
  /** Music Jobs only: the Provider's own id for the result, where a later request can name it to edit the music. */
  providerResultId?: string;
  /** Why a completed Job has fewer files than `parameters.n`, or a music Job fewer than the Provider made. */
  shortfall?: string;
  /** What each saved file turned out to be, in the order of `files`; a file litevision could not read is `null`. */
  observed?: Array<MediaFacts | null>;
  /** How the result differs from what was requested (ADR 0006); absent when it matched as far as litevision can tell. */
  mismatch?: string;
  /** `options`: for a rejected option, the `provider_options` keys the Provider's answer named, where litevision could tell. */
  error?: { kind: ProviderErrorKind; message: string; options?: string[] };
}

/**
 * One Source Job of a Job: an earlier Job whose result had the same content as one of the Job's reference images when
 * the Job started. The result's file may have been deleted or moved since; the reference may be a copy of it.
 */
export interface SourceJob {
  jobId: string;
  /** Which result of the Source Job, from 1 in the order of its files. */
  result: number;
  /** Where the Source Job saved that result. */
  file: string;
  /** The Reference of this Job that had its content: absolute path, as in `parameters`. */
  reference: string;
}

export const verdicts = ["good", "bad"] as const;
export type Verdict = (typeof verdicts)[number];

/** Long enough for one line, short enough to stay one. */
export const ratingReasonMaxLength = 200;

/**
 * One Rating line of `jobs.jsonl`: the User's verdict on a completed Job, or on one result of it. A later one for the
 * same Job and result supersedes it; a Rating of the whole Job and one of a single result stand side by side.
 */
export interface RatingRecord {
  type: "rating";
  jobId: string;
  /** Which result, from 1 in the order of the Job's `files`; absent when the Rating is about the whole Job. */
  result?: number;
  verdict: Verdict;
  /** One line. */
  reason: string;
  ratedAt: string;
}

/**
 * One Pick line of `jobs.jsonl`: the result the User chose within a Comparison (ADR 0009). A later one for the same
 * Comparison supersedes it. A Pick is a relative preference, not a Rating, and neither changes an Option Status (ADR 0011).
 */
export interface PickRecord {
  type: "pick";
  /** The Comparison's id, as its Jobs record it in `comparison`. */
  comparison: string;
  /** The picked Job, one of the Comparison's. */
  jobId: string;
  /** Which result of that Job, from 1 in the order of its files; absent when the User picked the Job as a whole. */
  result?: number;
  pickedAt: string;
}

/** A Job as it is now, with its current Ratings and, for a Job of a Comparison, the Comparison's current Pick. */
export interface RatedJob {
  job: JobRecord;
  /** At most one for the whole Job and one for each result, in the order they were recorded. */
  ratings: RatingRecord[];
  /** The current Pick of the Comparison the Job was started in, whichever of its Jobs was picked; absent until there is one. */
  pick?: PickRecord;
}

/** The current Rating of the whole Job, or of one result when `result` is given. */
export function ratingOf({ ratings }: RatedJob, result?: number): RatingRecord | undefined {
  return ratings.find((rating) => rating.result === result);
}

/** Why a Rating was not recorded. Its message is safe to show the Agent and the User. */
export class RatingError extends Error {
  constructor(
    readonly kind: "unknown-job" | "not-completed" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "RatingError";
  }
}

/** Why a Pick was not recorded. Its message is safe to show the Agent and the User. */
export class PickError extends Error {
  constructor(
    readonly kind: "unknown-comparison" | "not-in-comparison" | "not-completed" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "PickError";
  }
}

const historyPath = (dirs: Dirs) => join(dirs.home, "jobs.jsonl");
const lockPath = (dirs: Dirs) => join(dirs.home, "jobs.lock");

export async function appendHistory(dirs: Dirs, record: JobRecord | RatingRecord | PickRecord): Promise<void> {
  // The folder also holds credentials.json.
  await mkdir(dirs.home, { recursive: true, mode: 0o700 });
  await withFileLock(lockPath(dirs), () => appendFile(historyPath(dirs), `${JSON.stringify(record)}\n`));
}

/**
 * Appends a later record of a Job, unless the Job is no longer in the Job history: the User deleted it while it ran,
 * which only happens when it was taken for interrupted. Says whether it was appended, so a deleted Job never comes back.
 */
export async function appendJobUpdate(dirs: Dirs, record: JobRecord): Promise<boolean> {
  return withFileLock(lockPath(dirs), async () => {
    if (!parseRecords(await readHistoryText(dirs)).jobs.some((job) => job.id === record.id)) return false;
    await appendFile(historyPath(dirs), `${JSON.stringify(record)}\n`);
    return true;
  });
}

/** What {@link removeJobs} took out of the Job history, and what it left. */
export interface Removed {
  /** The removed Jobs as their latest records said they were. */
  jobs: JobRecord[];
  /** The current Picks that were of a removed Job; their Comparisons have no Pick now. */
  picks: PickRecord[];
  /** Every Job left, as {@link readJobs} gives them. */
  remaining: JobRecord[];
}

/**
 * Removes Jobs from the Job history for good: every record of them, their Ratings and any Pick of them. `choose` is
 * given the Jobs as they are now and returns the ids to remove; it runs while the history is locked, so what it chooses
 * from cannot change before the history is rewritten. A Comparison whose current Pick is of a removed Job loses that
 * Pick, and no earlier Pick takes its place. Lines that cannot be read are kept as they are.
 */
export async function removeJobs(dirs: Dirs, choose: (jobs: JobRecord[]) => Set<string>): Promise<Removed> {
  return withFileLock(lockPath(dirs), async () => {
    const text = await readHistoryText(dirs);
    const { jobs, picks } = parseRecords(text);
    const ids = choose(jobs);
    if (ids.size === 0) return { jobs: [], picks: [], remaining: jobs };
    const lostPicks = [...picks.values()].filter((pick) => ids.has(pick.jobId));
    const unpicked = new Set(lostPicks.map((pick) => pick.comparison));
    const kept = text.split("\n").filter((line) => {
      if (line.trim() === "") return false;
      const record = parseLine(line);
      if (isJobRecord(record)) return !ids.has(record.id);
      if (isRatingRecord(record)) return !ids.has(record.jobId);
      if (isPickRecord(record)) return !ids.has(record.jobId) && !unpicked.has(record.comparison);
      return true;
    });
    const { mode } = await stat(historyPath(dirs));
    await writeFileAtomic(historyPath(dirs), kept.map((line) => `${line}\n`).join(""), mode & 0o777);
    return { jobs: jobs.filter((job) => ids.has(job.id)), picks: lostPicks, remaining: jobs.filter((job) => !ids.has(job.id)) };
  });
}

/** Every Job as its latest record says it is now, oldest first. Lines that cannot be read are skipped. */
export async function readJobs(dirs: Dirs): Promise<JobRecord[]> {
  return (await readRecords(dirs)).jobs;
}

/** One Job as its latest record says it is now, if the history has it. */
export async function readJob(dirs: Dirs, id: string): Promise<JobRecord | undefined> {
  return (await readJobs(dirs)).find((job) => job.id === id);
}

/** Every Job with its current Ratings and its Comparison's current Pick, most recently started first. */
export async function readRatedJobs(dirs: Dirs): Promise<RatedJob[]> {
  const { jobs, ratings, picks } = await readRecords(dirs);
  return jobs
    .map((job) => {
      const pick = job.comparison === undefined ? undefined : picks.get(job.comparison);
      return { job, ratings: [...(ratings.get(job.id)?.values() ?? [])], ...(pick === undefined ? {} : { pick }) };
    })
    .sort((a, b) => Date.parse(b.job.createdAt) - Date.parse(a.job.createdAt));
}

/**
 * Records the User's verdict on a Job, or with `result` on one of its results. Only a completed Job can be rated; the
 * reason is kept to one line. Throws {@link RatingError} when the Job is unknown, has not completed, has no such
 * result, or the reason is empty.
 */
export async function rateJob(
  dirs: Dirs,
  rating: { jobId: string; result?: number; verdict: Verdict; reason: string },
  now: Date,
): Promise<RatingRecord> {
  const reason = rating.reason.replace(/\s+/g, " ").trim();
  if (reason === "") throw new RatingError("invalid", "Give a one-line reason for the Rating.");
  if (reason.length > ratingReasonMaxLength) {
    throw new RatingError("invalid", `Keep the reason to one line of at most ${ratingReasonMaxLength} characters.`);
  }
  const job = await readJob(dirs, rating.jobId);
  if (job === undefined) throw new RatingError("unknown-job", `litevision has no Job "${rating.jobId}".`);
  const { result } = rating;
  const problem = whyNotChosen(job, result, "rate");
  if (problem !== undefined) throw new RatingError(problem.kind, problem.message);
  const record: RatingRecord = {
    type: "rating",
    jobId: job.id,
    ...(result === undefined ? {} : { result }),
    verdict: rating.verdict,
    reason,
    ratedAt: now.toISOString(),
  };
  await appendHistory(dirs, record);
  return record;
}

/**
 * Records the User's Pick within a Comparison: one of its Jobs, or with `result` one result of it. Only a completed Job
 * can be picked. Throws {@link PickError} when the Comparison is unknown, the Job is not one of its Jobs, the Job has
 * not completed, or it has no such result.
 */
export async function pickResult(
  dirs: Dirs,
  pick: { comparison: string; jobId: string; result?: number },
  now: Date,
): Promise<PickRecord> {
  const ofComparison = (await readJobs(dirs)).filter((job) => job.comparison === pick.comparison);
  if (ofComparison.length === 0) throw new PickError("unknown-comparison", `litevision has no Comparison "${pick.comparison}".`);
  const job = ofComparison.find((job) => job.id === pick.jobId);
  if (job === undefined) {
    const ids = ofComparison.map((job) => job.id).join(", ");
    throw new PickError("not-in-comparison", `Job "${pick.jobId}" is not part of Comparison ${pick.comparison}, whose Jobs are ${ids}.`);
  }
  const { result } = pick;
  const problem = whyNotChosen(job, result, "pick");
  if (problem !== undefined) throw new PickError(problem.kind, problem.message);
  const record: PickRecord = {
    type: "pick",
    comparison: pick.comparison,
    jobId: job.id,
    ...(result === undefined ? {} : { result }),
    pickedAt: now.toISOString(),
  };
  await appendHistory(dirs, record);
  return record;
}

/**
 * Why a Job, or with `result` one result of it, cannot be rated or picked: it has not completed, or has no such result.
 * Undefined when it can be.
 */
function whyNotChosen(
  job: JobRecord,
  result: number | undefined,
  act: "rate" | "pick",
): { kind: "not-completed" | "invalid"; message: string } | undefined {
  if (job.outcome === "running") {
    return { kind: "not-completed", message: `Job ${job.id} is still running; it can be ${act === "rate" ? "rated" : "picked"} once it has completed.` };
  }
  if (job.outcome === "failed") {
    return { kind: "not-completed", message: `Job ${job.id} failed and saved no images, so there is nothing to ${act}.` };
  }
  if (result !== undefined && !(Number.isInteger(result) && result >= 1 && result <= job.files.length)) {
    const count = job.files.length === 1 ? "1 result" : `${job.files.length} results`;
    return { kind: "invalid", message: `Job ${job.id} has ${count}, numbered from 1 in the order of its files.` };
  }
  return undefined;
}

/**
 * One pass over `jobs.jsonl`: the latest record of each Job; per Job its latest Rating of the whole Job and of each
 * result, keyed by result number (0 for the whole Job) in the order they were recorded; and each Comparison's latest Pick.
 */
async function readRecords(dirs: Dirs): Promise<HistoryRecords> {
  return parseRecords(await readHistoryText(dirs));
}

/** The whole of `jobs.jsonl`; empty before the first Job. */
async function readHistoryText(dirs: Dirs): Promise<string> {
  try {
    return await readFile(historyPath(dirs), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

interface HistoryRecords {
  jobs: JobRecord[];
  ratings: Map<string, Map<number, RatingRecord>>;
  picks: Map<string, PickRecord>;
}

/** One line of `jobs.jsonl` parsed; undefined when it is not JSON. */
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function parseRecords(text: string): HistoryRecords {
  const jobs = new Map<string, JobRecord>();
  const ratings = new Map<string, Map<number, RatingRecord>>();
  const picks = new Map<string, PickRecord>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const record = parseLine(line);
    if (isRatingRecord(record)) {
      const ofJob = ratings.get(record.jobId) ?? new Map<number, RatingRecord>();
      ratings.set(record.jobId, ofJob);
      // Re-inserting keeps the Ratings in the order they were last recorded.
      ofJob.delete(record.result ?? 0);
      ofJob.set(record.result ?? 0, record);
      continue;
    }
    if (isPickRecord(record)) {
      picks.set(record.comparison, record);
      continue;
    }
    if (!isJobRecord(record)) continue;
    // Re-inserting moves the Job to where its latest record is, so a Job is ordered by when it last changed.
    jobs.delete(record.id);
    jobs.set(record.id, record);
  }
  return { jobs: [...jobs.values()], ratings, picks };
}

function isJobRecord(value: unknown): value is JobRecord {
  const record = value as Partial<JobRecord> | null;
  return typeof record === "object" && record !== null && record.type === "job" && typeof record.id === "string";
}

function isRatingRecord(value: unknown): value is RatingRecord {
  const record = value as Partial<RatingRecord> | null;
  return (
    typeof record === "object" &&
    record !== null &&
    record.type === "rating" &&
    typeof record.jobId === "string" &&
    verdicts.includes(record.verdict as Verdict) &&
    typeof record.reason === "string" &&
    (record.result === undefined || (Number.isInteger(record.result) && record.result >= 1))
  );
}

function isPickRecord(value: unknown): value is PickRecord {
  const record = value as Partial<PickRecord> | null;
  return (
    typeof record === "object" &&
    record !== null &&
    record.type === "pick" &&
    typeof record.comparison === "string" &&
    typeof record.jobId === "string" &&
    typeof record.pickedAt === "string" &&
    (record.result === undefined || (Number.isInteger(record.result) && record.result >= 1))
  );
}

/**
 * Whether a Job is still recorded as running though the litevision session running it has ended: its process is gone,
 * or it was recorded before Jobs named their process. `get_job` may still pick it up again; until then nothing runs it,
 * so it may be deleted.
 */
export function isInterrupted(job: Pick<JobRecord, "outcome" | "owner">): boolean {
  return job.outcome === "running" && (job.owner === undefined || !isOwnProcessAlive(job.owner.pid));
}

/** Whether a Job may be deleted: anything but a Job a live litevision process is still running. */
export function isDeletable(job: Pick<JobRecord, "outcome" | "owner">): boolean {
  return job.outcome !== "running" || isInterrupted(job);
}

/** Which Jobs to show or delete in the settings page: those matching every filter given. */
export interface JobFilter {
  /** The Alias the Job recorded, whether or not a Model has it now. */
  model?: string;
  outcome?: JobRecord["outcome"];
  modality?: Modality;
}

/** Whether a Job matches every filter given; a Job recorded before videos existed is an image Job. */
export function matchesFilter(job: Pick<JobRecord, "model" | "outcome" | "modality">, filter: JobFilter): boolean {
  return (
    (filter.model === undefined || job.model === filter.model) &&
    (filter.outcome === undefined || job.outcome === filter.outcome) &&
    (filter.modality === undefined || (job.modality ?? "image") === filter.modality)
  );
}

/** Which upstream model a Job ran on; an Alias may be renamed, so it is not part of this. */
export interface ModelKey {
  provider: string;
  protocol: string;
  modelId: string;
}

/** Whether a Job, or its evidence, ran on the given upstream model. */
export function ranOn(ran: ModelKey, model: ModelKey): boolean {
  return ran.provider === model.provider && ran.protocol === model.protocol && ran.modelId === model.modelId;
}

/** A current Rating with the Job it is about. */
export interface RatingWithJob {
  rating: RatingRecord;
  job: JobRecord;
}

/**
 * A Model's most recent current Ratings, newest first, at most `limit` (ADR 0008). A Model is followed by Provider,
 * Protocol and model id, so its Ratings survive renaming its Alias.
 */
export function recentRatings(jobs: RatedJob[], model: ModelKey, limit: number): RatingWithJob[] {
  return jobs
    .filter(({ job }) => ranOn(job, model))
    .flatMap(({ job, ratings }) => ratings.map((rating) => ({ rating, job })))
    .sort((a, b) => Date.parse(b.rating.ratedAt) - Date.parse(a.rating.ratedAt))
    .slice(0, limit);
}

/** A Comparison's current Pick with every Job of it still in the Job history, in the order they started. */
export interface PickedComparison {
  pick: PickRecord;
  jobs: JobRecord[];
}

/**
 * The current Picks of at most `limit` Comparisons a Model took part in, most recently picked first, each with all of
 * its Jobs (ADR 0009). The Model is followed as in {@link recentRatings}.
 */
export function recentPicks(jobs: RatedJob[], model: ModelKey, limit: number): PickedComparison[] {
  const comparisons = new Map<string, PickedComparison>();
  for (const { job, pick } of jobs) {
    if (pick === undefined || !ranOn(job, model) || comparisons.has(pick.comparison)) continue;
    comparisons.set(pick.comparison, { pick, jobs: [] });
  }
  for (const { job } of jobs) {
    if (job.comparison !== undefined) comparisons.get(job.comparison)?.jobs.push(job);
  }
  // A Comparison's Jobs usually share a start time; the stable sort then keeps them in their order in the Job history.
  for (const comparison of comparisons.values()) comparison.jobs.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return [...comparisons.values()].sort((a, b) => Date.parse(b.pick.pickedAt) - Date.parse(a.pick.pickedAt)).slice(0, limit);
}
