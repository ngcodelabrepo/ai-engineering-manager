import { Context } from "@temporalio/activity";

export interface StepObserver {
  /** Called once per real execution of an activity (not on replay). */
  onStep?(step: number, attempt: number): void;
}

/**
 * Activities for the sample workflow. Activities hold all side effects; workflows only
 * orchestrate. A factory lets tests and later modules inject dependencies.
 */
export function createActivities(observer: StepObserver = {}) {
  return {
    async performStep(step: number): Promise<string> {
      const { attempt } = Context.current().info;
      observer.onStep?.(step, attempt);
      return `step-${step}-done`;
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;
