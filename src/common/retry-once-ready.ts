/** Runs `init` once and shares the result, but forgets a FAILED attempt so the next call retries (a cold-start error must not stick for the life of the function instance). */
export function memoizeUntilFailure<T>(init: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => {
    if (!p) p = init().catch((e) => { p = null; throw e; });
    return p;
  };
}
