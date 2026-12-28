// lib/client/reopening-source.ts
// An EventSource that is opened again when the browser gives up on it. The browser reconnects by itself after a dropped
// connection, but an HTTP error answer (a 502 from the proxy, say) closes the source for good.

const CLOSED = 2; // EventSource.CLOSED
export const FIRST_RETRY_MS = 1_000;
export const MAX_RETRY_MS = 30_000;

/** `attach` adds the listeners, and is called again for every new source. */
export function openReopeningSource(url: string, attach: (source: EventSource) => void): { close: () => void } {
  let source: EventSource;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = FIRST_RETRY_MS;

  const connect = () => {
    timer = null;
    const current = new EventSource(url);
    source = current;
    current.addEventListener("open", () => {
      delay = FIRST_RETRY_MS;
    });
    current.addEventListener("error", () => {
      // Any other state means the browser is reconnecting on its own.
      if (current.readyState !== CLOSED || timer !== null) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, MAX_RETRY_MS);
    });
    attach(current);
  };
  connect();

  return {
    close: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      source.close();
    },
  };
}
