import { afterEach, describe, expect, it, vi } from "vitest";
import net from "node:net";
import { createListener, type Listener } from "@/lib/realtime/listen";

// The listener's start has a deadline (#146 review): a server that accepts the TCP connection but never finishes the
// handshake, or never answers LISTEN, must not leave the listener waiting for ever. Fake servers speak just enough of
// the Postgres wire protocol: AuthenticationOk and ReadyForQuery after the startup message, and, when told to,
// CommandComplete for a query.

type Fake = { url: string; connections: () => number; closed: () => number; close: () => Promise<void> };

const msg = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, "ascii");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const int32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const authOk = () => msg("R", int32(0));
const ready = () => msg("Z", Buffer.from("I"));
const listenDone = () => msg("C", Buffer.from("LISTEN\0"));

/** handshake: answer the startup message. answerQueriesFrom: the connection (1-based) from which queries are answered. */
async function fakeServer(options: { handshake: boolean; answerQueriesFrom?: number }): Promise<Fake> {
  let connections = 0;
  let closed = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    const n = ++connections;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => {
      closed++;
      sockets.delete(socket);
    });
    let started = false;
    socket.on("data", (chunk) => {
      if (!started) {
        started = true; // the startup message
        if (options.handshake) socket.write(Buffer.concat([authOk(), ready()]));
        return;
      }
      if (chunk[0] === "Q".charCodeAt(0) && options.answerQueriesFrom !== undefined && n >= options.answerQueriesFrom) {
        socket.write(Buffer.concat([listenDone(), ready()]));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `postgres://u:p@127.0.0.1:${port}/db`,
    connections: () => connections,
    closed: () => closed,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

describe("the listener's start has a deadline", () => {
  let listener: Listener | null = null;
  let fake: Fake | null = null;
  afterEach(async () => {
    await listener?.stop();
    await fake?.close();
    listener = null;
    fake = null;
    vi.restoreAllMocks();
  });

  const listen = (url: string, onConnect = vi.fn()) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    listener = createListener({
      channel: "test_channel",
      label: "test",
      onNotification: () => {},
      onConnect,
      startupMs: 200,
      healthMs: 60_000,
      connectionString: () => url,
    });
    listener.start();
    return onConnect;
  };

  it("a server that accepts the connection but never finishes the handshake: given up, closed, and tried again", async () => {
    fake = await fakeServer({ handshake: false });
    listen(fake.url);
    expect(await until(() => fake!.closed() >= 1, 2000)).toBe(true); // closed after ~200 ms, not left hanging
    expect(await until(() => fake!.connections() >= 2, 3000)).toBe(true); // and tried again after the 1 s back-off
    expect(listener!.isConnected()).toBe(false);
  });

  it("a server that never answers LISTEN: given up, closed, and connected once it answers", async () => {
    fake = await fakeServer({ handshake: true, answerQueriesFrom: 2 });
    const onConnect = listen(fake.url);
    expect(await until(() => fake!.closed() >= 1, 2000)).toBe(true);
    expect(onConnect).not.toHaveBeenCalled();
    expect(await until(() => listener!.isConnected(), 4000)).toBe(true);
    expect(onConnect).toHaveBeenCalledWith(false); // the first good start, not a reconnect
    expect(fake.connections()).toBe(2);
  });
});
