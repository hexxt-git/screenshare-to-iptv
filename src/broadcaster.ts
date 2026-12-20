const PACKET = 188;
const PAT_PID = 0;
const PMT_PID = 0x1000;
const VIDEO_PID = 0x100;
const MAX_CLIENT_BUFFER = 8 * 1024 * 1024;

interface Client {
  controller: ReadableStreamDefaultController<Uint8Array>;
  waitingForKeyframe: boolean;
}

const pidOf = (packet: Uint8Array) => ((packet[1]! & 0x1f) << 8) | packet[2]!;

function isKeyframeStart(packet: Uint8Array): boolean {
  const hasAdaptation = (packet[3]! & 0x20) !== 0;
  return pidOf(packet) === VIDEO_PID && hasAdaptation && packet[4]! > 0 && (packet[5]! & 0x40) !== 0;
}

/**
 * Fans one live MPEG-TS stream out to many HTTP clients. Everything since the last
 * keyframe is kept, so a new client gets a decodable picture immediately.
 */
export class Broadcaster {
  private clients = new Set<Client>();
  private partial = new Uint8Array(0);
  private pat?: Uint8Array;
  private pmt?: Uint8Array;
  private sinceKeyframe: Uint8Array[] = [];

  get clientCount() {
    return this.clients.size;
  }

  subscribe(): ReadableStream<Uint8Array> {
    let client: Client;
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          client = { controller, waitingForKeyframe: this.sinceKeyframe.length === 0 };
          for (const chunk of this.sinceKeyframe) controller.enqueue(chunk);
          this.clients.add(client);
        },
        cancel: () => {
          this.clients.delete(client);
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: MAX_CLIENT_BUFFER }),
    );
  }

  push(chunk: Uint8Array) {
    const data = new Uint8Array(this.partial.length + chunk.length);
    data.set(this.partial);
    data.set(chunk, this.partial.length);

    const end = data.length - (data.length % PACKET);
    this.partial = data.slice(end);

    let start = 0;
    for (let i = 0; i < end; i += PACKET) {
      const packet = data.subarray(i, i + PACKET);
      const pid = pidOf(packet);
      if (pid === PAT_PID) this.pat = packet.slice();
      else if (pid === PMT_PID) this.pmt = packet.slice();
      else if (this.pat && this.pmt && isKeyframeStart(packet)) {
        this.send(data.subarray(start, i));
        start = i;
        this.startGroup();
      }
    }
    this.send(data.subarray(start, end));
  }

  /** Forgets the current stream so clients resume cleanly when the encoder restarts. */
  reset() {
    this.partial = new Uint8Array(0);
    this.pat = this.pmt = undefined;
    this.sinceKeyframe = [];
    for (const client of this.clients) client.waitingForKeyframe = true;
  }

  private startGroup() {
    const header = Buffer.concat([this.pat!, this.pmt!]);
    this.sinceKeyframe = [header];
    for (const client of this.clients) {
      if ((client.controller.desiredSize ?? 0) > 0) client.waitingForKeyframe = false;
    }
    this.deliver(header);
  }

  private send(bytes: Uint8Array) {
    if (bytes.length === 0) return;
    if (this.sinceKeyframe.length > 0) this.sinceKeyframe.push(bytes);
    this.deliver(bytes);
  }

  private deliver(bytes: Uint8Array) {
    for (const client of this.clients) {
      if (client.waitingForKeyframe) continue;
      if ((client.controller.desiredSize ?? 0) <= 0) {
        client.waitingForKeyframe = true;
        continue;
      }
      client.controller.enqueue(bytes);
    }
  }
}
