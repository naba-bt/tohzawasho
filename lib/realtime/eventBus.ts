type Client = {
  id: number;
  businessId: string;
  controller: ReadableStreamDefaultController;
};

const clients = new Set<Client>();
let clientCounter = 0;

function send(controller: ReadableStreamDefaultController, data: unknown) {
  controller.enqueue(`data: ${JSON.stringify(data)}\n\n`);
}

/** Subscribe a new SSE client for a specific business. Returns an unsubscribe function. */
export function subscribe(
  businessId: string,
  controller: ReadableStreamDefaultController,
) {
  const client: Client = { id: ++clientCounter, businessId, controller };
  clients.add(client);

  // Initial hello acknowledging the connection
  send(controller, { type: "connected", businessId });

  const keepAlive = setInterval(() => {
    try {
      controller.enqueue(":keepalive\n\n");
    } catch {
      // If enqueue fails, the stream is likely closed; cleanup below.
    }
  }, 15000);

  const unsubscribe = () => {
    clearInterval(keepAlive);
    clients.delete(client);
  };

  return unsubscribe;
}

/** Broadcast an arbitrary event payload to all connected clients. */
export function broadcast(event: unknown) {
  for (const client of clients) {
    try {
      send(client.controller, event);
    } catch {
      clients.delete(client);
    }
  }
}

/** Notify dashboards for a specific business that analytics changed. */
export function notifyAnalyticsUpdate(businessId: string) {
  const event = { type: "analytics-updated", businessId, ts: Date.now() };
  for (const client of clients) {
    if (client.businessId === businessId) {
      try {
        send(client.controller, event);
      } catch {
        clients.delete(client);
      }
    }
  }
}
