import "@testing-library/jest-dom";
import { TextEncoder, TextDecoder } from "util";

if (!global.TextEncoder) global.TextEncoder = TextEncoder;
if (!global.TextDecoder) global.TextDecoder = TextDecoder;
if (!global.EventSource) {
  global.EventSource = class MockEventSource {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  };
}
if (!global.ResizeObserver) {
  global.ResizeObserver = class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
