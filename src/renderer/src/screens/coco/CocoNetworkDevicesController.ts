import type { NetworkSnapshot } from "../../../../network/types.js";
import { CocoNetworkDevicesView } from "./CocoNetworkDevicesView.js";

export type CocoNetworkDevicesControllerOptions = {
  snapshot(): Promise<NetworkSnapshot | undefined>;
  setEnabled(enabled: boolean): Promise<void>;
  setBlocked(shortId: string, blocked: boolean): Promise<void>;
  subscribe?(listener: () => void): () => void;
};

export class CocoNetworkDevicesController {
  readonly view: CocoNetworkDevicesView;
  private destroyed = false;
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly options: CocoNetworkDevicesControllerOptions) {
    this.view = new CocoNetworkDevicesView({
      setEnabled: enabled => { void this.apply(this.options.setEnabled(enabled)); },
      setBlocked: (shortId, blocked) => { void this.apply(this.options.setBlocked(shortId, blocked)); },
    });
    this.unsubscribe = this.options.subscribe?.(() => { void this.refresh(); });
    void this.refresh();
  }

  async refresh(): Promise<void> {
    if (this.destroyed) return;
    try {
      const snapshot = await this.options.snapshot();
      if (!this.destroyed && snapshot) this.view.update(snapshot);
    } catch {
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribe?.();
    this.view.destroy();
  }

  private async apply(pending: Promise<void>): Promise<void> {
    try {
      await pending;
    } catch {
    }
    await this.refresh();
  }
}
