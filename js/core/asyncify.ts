// SPDX-License-Identifier: MIT
// Minimal Binaryen Asyncify driver for no-JSPI runtimes (iOS 18/WebKit without JSPI).
// Used only when WebAssembly.Suspending/promising are unavailable.

export type WasmExports = Record<string, any>;

export interface AsyncifyHandle {
  /** Wrap an import that may return a Promise (suspending). */
  wrapImport<T extends (...args: any[]) => any>(fn: T): (...args: Parameters<T>) => any;
  /** Wrap an export that may be resumed via asyncify. */
  wrapExport<T extends (...args: any[]) => any>(name: string): (...args: Parameters<T>) => Promise<any>;
  bind(exports: WasmExports): void;
}

export function createAsyncify(getExports: () => WasmExports | undefined): AsyncifyHandle {
  let exports: WasmExports | undefined;
  let unwinding = false;
  let rewinding = false;
  let pending: Promise<any> | null = null;
  let result: any = undefined;
  // Data struct for asyncify: [start, end] of unwind/rewind stack area.
  // We allocate a small static region in wasm memory if exported, else use defaults.
  let dataPtr = 16;

  function ensureData() {
    if (!exports) return;
    // Some builds export asyncify_get_state only; data ptr just needs to point to 8 bytes.
    // We'll use a fixed low address (16) which is in linear memory but reserved area;
    // better: allocate in a small scratch. For now this is best-effort.
    try {
      const mem: WebAssembly.Memory | undefined = exports.memory;
      if (mem && mem.buffer.byteLength > 1024) {
        const u32 = new Uint32Array(mem.buffer);
        // dataPtr points to {stackStart, stackEnd}
        dataPtr = 64;
        u32[dataPtr >> 2] = 128;      // stack start
        u32[(dataPtr >> 2) + 1] = 4096; // stack end
      }
    } catch {}
  }

  const handle: AsyncifyHandle = {
    bind(ex) {
      exports = ex;
      ensureData();
    },
    wrapImport(fn) {
      return (...args: any[]) => {
        exports = exports || getExports();
        if (rewinding) {
          exports?.asyncify_stop_rewind?.();
          rewinding = false;
          const r = result;
          result = undefined;
          return r;
        }
        const r = fn(...args);
        if (r && typeof r.then === "function") {
          unwinding = true;
          pending = r.then((v: any) => { result = v; }, (e: any) => { result = e; throw e; });
          try { exports?.asyncify_start_unwind?.(dataPtr); } catch {}
          return 0;
        }
        return r;
      };
    },
    wrapExport(name) {
      return async (...args: any[]) => {
        exports = exports || getExports();
        const ex = exports as any;
        const fn = ex?.[name];
        if (typeof fn !== "function") throw new Error(`missing export ${name}`);
        let r = fn(...args);
        while (unwinding) {
          unwinding = false;
          if (pending) { await pending; pending = null; }
          rewinding = true;
          try { exports?.asyncify_start_rewind?.(dataPtr); } catch {}
          r = fn(...args);
        }
        return r;
      };
    },
  };
  return handle;
}
