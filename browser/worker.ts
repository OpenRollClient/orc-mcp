import type { IBrowserRelay } from "./relay";

import { BROKER_TARGET, CONTENT_PORT, EBrowserMessage, EBrowserStatus, isMessage, isOrcPage } from "./protocol";
import { createBrowserRelay } from "./relay";

interface IDocumentPairing {
  documentId: string;
  relay: IBrowserRelay | undefined;
  port: IChromePort | undefined;
  status: EBrowserStatus;
  token: string;
}

const pairings = new Map<number, IDocumentPairing>();
const popup = chrome.runtime.getURL("popup.html");

function drop(tabId: number, pairing: IDocumentPairing): void {
  if (pairings.get(tabId) !== pairing) return;
  pairings.delete(tabId);
  pairing.token = "";
  pairing.relay?.close();
  pairing.port?.disconnect();
}

chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender;
  const tabId = sender?.tab?.id;
  const pairing = tabId === undefined ? undefined : pairings.get(tabId);
  if (
    port.name !== CONTENT_PORT ||
    sender?.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !isOrcPage(sender.url) ||
    tabId === undefined ||
    !pairing ||
    !pairing.token ||
    pairing.port ||
    sender.documentId !== pairing.documentId
  ) {
    port.disconnect();
    return;
  }
  pairing.port = port;
  pairing.relay = createBrowserRelay({
    url: BROKER_TARGET,
    token: pairing.token,
    sendToTab(message) {
      if (pairing.port) {
        try {
          pairing.port.postMessage(message);
        } catch {
          drop(tabId, pairing);
        }
      }
    },
    onStatus(status) {
      if (status !== EBrowserStatus.Connected) pairing.token = "";
      pairing.status = status;
    },
  });
  pairing.token = "";
  const relay = pairing.relay;
  port.onMessage.addListener((message) => relay.receive(message));
  port.onDisconnect.addListener(() => {
    pairing.port = undefined;
    if (pairing.status !== EBrowserStatus.Failed) drop(tabId, pairing);
  });
});

async function pair(tabId: number, token: string): Promise<EBrowserStatus> {
  const tab = await chrome.tabs.get(tabId);
  if (!isOrcPage(tab.url)) return EBrowserStatus.Failed;
  const existing = pairings.get(tabId);
  if (existing) drop(tabId, existing);
  const pairing: IDocumentPairing = {
    documentId: "",
    relay: undefined,
    port: undefined,
    status: EBrowserStatus.Waiting,
    token,
  };
  pairings.set(tabId, pairing);
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    if (!injection || injection.frameId !== 0 || !injection.documentId || pairings.get(tabId) !== pairing) {
      drop(tabId, pairing);
      return EBrowserStatus.Failed;
    }
    pairing.documentId = injection.documentId;
    const accepted = await chrome.tabs.sendMessage(
      tabId,
      { type: EBrowserMessage.PairDocument },
      { documentId: pairing.documentId },
    );
    if (isMessage(accepted, EBrowserMessage.PairDocument) && pairings.get(tabId) === pairing) {
      setTimeout(() => {
        if (!pairing.port && pairing.status === EBrowserStatus.Waiting) drop(tabId, pairing);
      }, 5_000);
      return pairing.status;
    }
  } catch {
    drop(tabId, pairing);
    return EBrowserStatus.Failed;
  }
  drop(tabId, pairing);
  return EBrowserStatus.Failed;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== popup) return;
  if (isMessage(message, EBrowserMessage.Pair)) {
    const { tabId, token } = message;
    if (
      typeof tabId !== "number" ||
      !Number.isSafeInteger(tabId) ||
      tabId < 0 ||
      typeof token !== "string" ||
      token.length < 32 ||
      token.length > 256
    ) {
      reply(EBrowserStatus.Failed);
      return;
    }
    void pair(tabId, token).then(reply, () => reply(EBrowserStatus.Failed));
    return true;
  }
  if (isMessage(message, EBrowserMessage.Status) && typeof message.tabId === "number")
    reply(pairings.get(message.tabId)?.status ?? EBrowserStatus.Unpaired);
  if (isMessage(message, EBrowserMessage.Disconnect) && typeof message.tabId === "number") {
    const pairing = pairings.get(message.tabId);
    if (pairing) drop(message.tabId, pairing);
    reply(EBrowserStatus.Unpaired);
  }
});
