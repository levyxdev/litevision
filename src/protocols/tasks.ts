import { z } from "zod";
import { providerError, providerLabel } from "./errors.ts";
import { ProviderError, type JobImages, type ProviderErrorKind } from "./protocol.ts";

/**
 * For Providers whose image Job is one or more server-side tasks, each polled until it ends (APIMart, APIMODELS): what
 * such a Job keeps in its resume handle, and how its images are gathered once every task has ended.
 */

/** The tasks an image Job submitted, how many it asked for, and why the rest were never submitted. */
export interface SubmittedTasks {
  taskIds: string[];
  /** At least `taskIds.length`; more when a submission failed. */
  requested: number;
  submissionFailure?: Error;
}

const errorKinds = ["auth", "balance", "refusal", "rate_limit", "unsupported", "rejected_option", "cancelled", "other"] as const satisfies readonly ProviderErrorKind[];

/** The resume handle's fields for {@link SubmittedTasks}; a Protocol may extend it with its own. */
export const tasksHandleSchema = z.object({
  taskIds: z.array(z.string()).min(1),
  requested: z.number().int().positive().optional(),
  submissionFailure: z.object({ kind: z.enum(errorKinds), message: z.string() }).optional(),
});

/** The resume handle for `tasks`, so a Job picked up after a restart reports the same shortfall. */
export function tasksHandle({ taskIds, requested, submissionFailure }: SubmittedTasks): z.infer<typeof tasksHandleSchema> {
  return {
    taskIds,
    ...(requested === taskIds.length ? {} : { requested }),
    ...(submissionFailure === undefined
      ? {}
      : { submissionFailure: { kind: submissionFailure instanceof ProviderError ? submissionFailure.kind : "other", message: submissionFailure.message } }),
  };
}

/** The tasks a resume handle holds. */
export function tasksFromHandle(handle: z.infer<typeof tasksHandleSchema>): SubmittedTasks {
  const { taskIds, requested, submissionFailure } = handle;
  return {
    taskIds,
    requested: requested ?? taskIds.length,
    ...(submissionFailure === undefined ? {} : { submissionFailure: new ProviderError(submissionFailure.kind, submissionFailure.message) }),
  };
}

/**
 * Polls every task with `poll` and keeps whatever images came back. Only when none did does the Job fail, with the
 * first error; otherwise the result's shortfall counts the tasks that failed or were never submitted. Shutting down
 * abandons the Job, whatever else happened to its tasks.
 */
export async function gatherTaskImages(
  tasks: SubmittedTasks,
  providerId: string,
  poll: (taskId: string) => Promise<JobImages>,
): Promise<JobImages> {
  const settled = await Promise.allSettled(tasks.taskIds.map((taskId) => poll(taskId)));
  const abandoned = settled.find((outcome) => outcome.status === "rejected" && !(outcome.reason instanceof ProviderError));
  if (abandoned !== undefined && abandoned.status === "rejected") throw abandoned.reason;

  const done = settled.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []));
  const pollFailures = settled.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason as Error] : []));
  const failures = [...(tasks.submissionFailure === undefined ? [] : [tasks.submissionFailure]), ...pollFailures];
  const images = done.flatMap((result) => result.images);
  if (images.length === 0) throw failures[0] ?? providerError("other", providerId, "it returned no images.");

  const costs = done.flatMap((result) => (result.cost === undefined ? [] : [result.cost]));
  const missing = tasks.requested - tasks.taskIds.length + pollFailures.length;
  return {
    images,
    ...(costs.length === 0 ? {} : { cost: costs.reduce((sum, cost) => sum + cost, 0) }),
    ...(missing === 0 ? {} : { shortfall: `${missing} of ${tasks.requested} tasks at ${providerLabel(providerId)} failed: ${failures[0]?.message ?? "they were never submitted."}` }),
  };
}
