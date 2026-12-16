import { EBrowserMessage, EBrowserStatus, isOrcPage } from "./protocol";

const status = document.querySelector("#status");
const form = document.querySelector("form");
const input = document.querySelector("#token");
const disconnect = document.querySelector("#disconnect");

function showState(state: unknown): void {
  if (
    !(status instanceof HTMLElement) ||
    !(disconnect instanceof HTMLButtonElement) ||
    !(form instanceof HTMLFormElement)
  )
    return;
  const pairing = state === EBrowserStatus.Connected || state === EBrowserStatus.Waiting;
  form.hidden = pairing;
  disconnect.hidden = !pairing;
  if (state === EBrowserStatus.Connected) status.textContent = "This tab is connected.";
  else if (state === EBrowserStatus.Waiting) status.textContent = "Enable MCP access in the ORC tab to finish pairing.";
  else if (state === EBrowserStatus.Failed) status.textContent = "Pairing failed. Check the launcher and token.";
  else status.textContent = "";
}

async function initialize(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;
  if (
    !(status instanceof HTMLElement) ||
    !(form instanceof HTMLFormElement) ||
    !(input instanceof HTMLInputElement) ||
    !(disconnect instanceof HTMLButtonElement)
  )
    return;
  if (tabId === undefined || !isOrcPage(tab?.url)) {
    form.hidden = true;
    status.textContent = "Select an openrollclient.com tab to pair it.";
    return;
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const token = input.value;
    input.value = "";
    void chrome.runtime
      .sendMessage({ type: EBrowserMessage.Pair, tabId, token })
      .then(showState, () => showState(EBrowserStatus.Failed));
  });
  disconnect.addEventListener("click", () => {
    void chrome.runtime
      .sendMessage({ type: EBrowserMessage.Disconnect, tabId })
      .then(showState, () => showState(EBrowserStatus.Failed));
  });
  showState(await chrome.runtime.sendMessage({ type: EBrowserMessage.Status, tabId }));
}

void initialize().catch(() => showState(EBrowserStatus.Failed));
