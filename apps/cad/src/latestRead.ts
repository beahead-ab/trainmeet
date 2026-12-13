// A refresh can finish after a later refresh, a save or a change of module.
// Versions alone cannot order responses: approval can change the same version
// and the owner may deliberately open an older version from the history.
export class LatestRead<T> {
  private generation = 0;

  cancel() {
    this.generation++;
  }

  async read(request: Promise<T>, show: (value: T) => void, failed?: (error: unknown) => void) {
    const generation = ++this.generation;
    let value: T;
    try {
      value = await request;
    } catch (error) {
      if (this.generation === generation) failed?.(error);
      return;
    }
    if (this.generation === generation) show(value);
  }
}
