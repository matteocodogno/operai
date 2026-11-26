import { DeactivationIncomplete, runDeactivation } from "../../calendar/deactivation";
import { singletonHandler } from "../singletons";

/**
 * `calendar_deactivation` (specs/20261126-meeting-scheduling T28; plan.md § Reminders, deactivation; AC-10.1): a singleton, every 20
 * minutes. One pass asks auth which creators of future scheduled drafts are deactivated and cancels their meetings
 * (`calendar/deactivation.ts`). A pass that left something for the next run (auth down, Google transient, a write in flight) ends as
 * a closed failure code, so the singleton comes back in 5 minutes instead of 20; the job puts itself back in the queue either way.
 */
export const calendarDeactivation = singletonHandler("calendar_deactivation", async () => {
  const summary = await runDeactivation();
  if (summary.retry > 0) throw new DeactivationIncomplete();
});
