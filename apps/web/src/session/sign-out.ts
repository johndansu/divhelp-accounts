/**
 * How long sign-out waits for this person's unsent work to go (decision 19, John, 1 Jan 2027).
 * On a slow connection the upload can take minutes, and sign-out must not seem stuck: whatever
 * has not gone stays on the PC and is sent at their next sign-in there.
 */
export const SIGN_OUT_WAIT_MS = 15_000;

/** Waits for the work, or for the time to run out, whichever comes first. */
export async function waitAtMost(
  work: Promise<unknown>,
  ms: number,
): Promise<'done' | 'timed_out'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => resolve('timed_out'), ms);
  });
  try {
    return await Promise.race([work.then(() => 'done' as const), timeUp]);
  } finally {
    clearTimeout(timer);
  }
}
