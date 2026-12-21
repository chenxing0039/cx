export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  connected: boolean;
}

export class MidiManager {
  private access: MIDIAccess | null = null;
  private onMessageCb: ((noteName: string, raw: Uint8Array) => void) | null = null;

  public async init(onMessage: (noteName: string, raw: Uint8Array) => void): Promise<MidiDeviceInfo[]> {
    this.onMessageCb = onMessage;
    if (!navigator.requestMIDIAccess) return [];
    try {
      this.access = await navigator.requestMIDIAccess();
      this.bindInputs();
      return this.listDevices();
    } catch {
      return [];
    }
  }

  public listDevices(): MidiDeviceInfo[] {
    if (!this.access) return [];
    const list: MidiDeviceInfo[] = [];
    this.access.inputs.forEach((input) => {
      list.push({
        id: input.id,
        name: input.name || 'MIDI Device',
        manufacturer: input.manufacturer || '',
        connected: input.state === 'connected'
      });
    });
    return list;
  }

  private bindInputs() {
    if (!this.access) return;
    this.access.inputs.forEach((input) => {
      input.onmidimessage = (evt) => {
        const data = evt.data;
        if (!data || data.length < 2) return;
        const status = data[0] & 0xf0;
        if (status === 0x90 && data[2] > 0) {
          const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
          const noteName = `Note ${notes[data[1] % 12]}${Math.floor(data[1] / 12) - 1}`;
          this.onMessageCb?.(noteName, data);
        }
      };
    });
  }
}
