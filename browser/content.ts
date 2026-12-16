import {
  CHANNEL,
  CONTENT_PORT,
  EBrowserMessage,
  isBrowserContext,
  isBrowserRegistration,
  isBrowserRequest,
  isBrowserResponse,
  isMessage,
  isOrcOrigin,
} from "./protocol";

declare global {
  interface Window {
    orcMcpContentInstalled?: true;
  }
}

function install(): void {
  const origin = window.location.origin;
  if (window.top !== window || !isOrcOrigin(origin) || window.orcMcpContentInstalled) return;
  window.orcMcpContentInstalled = true;
  let worker: IChromePort | undefined;
  let page: MessagePort | undefined;

  function close(): void {
    page?.postMessage({ type: EBrowserMessage.Disconnected });
    page?.close();
    page = undefined;
    const previous = worker;
    worker = undefined;
    previous?.disconnect();
  }

  window.addEventListener("pagehide", close);
  window.addEventListener("message", (event) => {
    if (
      !worker ||
      page ||
      event.source !== window ||
      event.origin !== origin ||
      !isMessage(event.data, EBrowserMessage.Ready) ||
      event.data.channel !== CHANNEL
    )
      return;
    const bridge = new MessageChannel();
    page = bridge.port1;
    page.onmessage = (event) => {
      const message: unknown = event.data;
      if (isMessage(message, EBrowserMessage.Disconnect)) {
        close();
        return;
      }
      if (isBrowserRegistration(message) || isBrowserContext(message) || isBrowserResponse(message))
        worker?.postMessage(message);
    };
    window.postMessage({ channel: CHANNEL, type: EBrowserMessage.Connect }, origin, [bridge.port2]);
  });

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !isMessage(message, EBrowserMessage.PairDocument)) return;
    close();
    const port = chrome.runtime.connect({ name: CONTENT_PORT });
    worker = port;
    port.onDisconnect.addListener(() => {
      if (worker === port) close();
    });
    port.onMessage.addListener((message) => {
      if (isMessage(message, EBrowserMessage.Disconnected)) {
        close();
        return;
      }
      if (isMessage(message, EBrowserMessage.Connected) || isBrowserRequest(message)) page?.postMessage(message);
    });
    window.postMessage({ channel: CHANNEL, type: EBrowserMessage.Probe }, origin);
    reply({ type: EBrowserMessage.PairDocument });
  });
}

install();
