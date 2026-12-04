// Reads the tab in video frames off the main thread (about a tenth of a second per frame).
import { readTabFrame, type TabFrame } from './tabReader';

export interface TabRequest {
  id: number;
  width: number;
  height: number;
  strings: number;
  rgba: Uint8ClampedArray;
}

export interface TabResponse {
  id: number;
  frame: TabFrame | null;
}

self.onmessage = (event: MessageEvent<TabRequest>) => {
  const { id, width, height, strings, rgba } = event.data;
  let frame: TabFrame | null = null;
  try {
    frame = readTabFrame({ width, height, data: rgba }, strings);
  } catch (error) {
    console.warn('A frame could not be read for a tab', error);
  }
  const response: TabResponse = { id, frame };
  self.postMessage(response);
};
