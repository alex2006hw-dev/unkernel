// SPDX-License-Identifier: MIT
// Raw Ethernet frame relay: bridges the guest's kwnet frames to a WebSocket.
// Used by WorkAgent to pipe frames to a Swift TCP/IP gateway (ARP/DHCP/TCP/UDP/NAT).
import type { Kernel } from "./kernel.ts";

export interface EthernetRelayOptions {
  /** Called with human-readable status messages. */
  log?: (msg: string) => void;
  /** WebSocket factory (for tests / Node). Defaults to globalThis.WebSocket. */
  WebSocket?: typeof WebSocket;
}

/**
 * A net backend that forwards raw Ethernet frames over a WebSocket.
 * The remote end is expected to be a frame-level gateway (e.g. WorkAgent VMNetworkGateway).
 */
export class EthernetRelay {
  readonly mac = new Uint8Array([0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
  private readonly url: string;
  private readonly log?: (msg: string) => void;
  private readonly WS: typeof WebSocket;
  private kernel: Kernel | null = null;
  private ws: WebSocket | null = null;
  private pending: Uint8Array[] = [];

  constructor(url: string, opts: EthernetRelayOptions = {}) {
    this.url = url;
    this.log = opts.log;
    this.WS = opts.WebSocket ?? (globalThis as any).WebSocket;
  }

  attach(kernel: Kernel): void {
    this.kernel = kernel;
    this.open();
  }

  private open(): void {
    if (!this.WS) {
      this.log?.("[net-relay] no WebSocket available");
      return;
    }
    const ws = new this.WS(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.log?.(`[net-relay] connected ${this.url}`);
      for (const f of this.pending) ws.send(f);
      this.pending.length = 0;
    };
    ws.onmessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (data instanceof ArrayBuffer) {
        this.kernel?.receiveFrame(new Uint8Array(data));
      } else if (ArrayBuffer.isView(data)) {
        this.kernel?.receiveFrame(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
    };
    ws.onclose = (ev: CloseEvent) => {
      this.log?.(`[net-relay] closed code=${(ev as any).code ?? ""}`);
      if (this.ws === ws) this.ws = null;
    };
    ws.onerror = () => {
      this.log?.("[net-relay] websocket error");
    };
  }

  /** Frame from the guest. */
  send(frame: Uint8Array): void {
    const ws = this.ws;
    if (ws && ws.readyState === 1 /* OPEN */) {
      ws.send(frame);
    } else if (this.pending.length < 1024) {
      this.pending.push(frame.slice());
    }
  }

  close(): void {
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.pending.length = 0;
  }
}

export function ethernetRelay(url: string, opts: EthernetRelayOptions = {}): EthernetRelay {
  return new EthernetRelay(url, opts);
}
