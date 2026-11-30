export function Loading() {
  return (
    <p className="state state--loading" role="status">
      Loading…
    </p>
  );
}

export function Failed({ error }: { error: string }) {
  return (
    <p className="state state--error" role="alert">
      Could not load this: {error}
    </p>
  );
}
