import { maintainChannels } from "../../calendar/channels";
import { singletonHandler } from "../singletons";

/**
 * `calendar_channels` (specs/20261126-meeting-scheduling T24; plan.md § Sync from Google): a singleton, hourly and woken on demand.
 * One pass keeps the push channels right: opens the missing ones, renews those with less than 24 h left (new first, then the old is
 * stopped), stops those of organisers with no followed meeting, and retries what failed before (`calendar/channels.ts`). Whatever
 * the pass does, the job puts itself back in the queue (`jobs/singletons.ts`).
 */
export const calendarChannels = singletonHandler("calendar_channels", async () => {
  await maintainChannels();
});
