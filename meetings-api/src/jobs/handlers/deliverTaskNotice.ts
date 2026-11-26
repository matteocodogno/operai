import { PermanentJobError, type JobHandler } from "../runner";

/** STUB (specs/20261126-meeting-scheduling T8): T13 replaces this file's handler. Until then a job of this kind fails permanently, as `not_implemented`. */
export const deliverTaskNotice: JobHandler = async () => {
  throw new PermanentJobError("not_implemented");
};
